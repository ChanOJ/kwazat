#!/usr/bin/env bash
# Deploys an image to the Kwazat jobs of one environment, then checks it:
#   1. points kwazat-migrate and kwazat-researcher at the image (by digest);
#   2. runs kwazat-migrate and waits for it;
#   3. runs kwazat-researcher with its default arguments (free identity-only smoke run).
#
# Environment:
#   SCW_SECRET_KEY  API key allowed to manage the environment's jobs (CI deploy identity)
#   SCW_PROJECT_ID  Scaleway project of the environment
#   IMAGE           rg.fr-par.scw.cloud/kwazat/researcher@sha256:...
#
# Network hiccups are retried (reads and image updates are idempotent); a job that fails is
# reported at once. A run the platform loses (internal_error) is started once more; any other
# state (unknown_state, or one this script does not know) fails at once rather than waiting.
# A run Scaleway never takes out of "queued" (platform capacity or incident) is reported as such
# and stopped, so it cannot start hours later after newer deploys.
set -euo pipefail

: "${SCW_SECRET_KEY:?}" "${SCW_PROJECT_ID:?}" "${IMAGE:?}"
[[ "$IMAGE" == *@sha256:* ]] || { echo "IMAGE must be a digest reference: $IMAGE" >&2; exit 1; }

API=https://api.scaleway.com/serverless-jobs/v1alpha1/regions/fr-par
RUN_TIMEOUT_S=${RUN_TIMEOUT_S:-900}
STATUS_URL=https://status.scaleway.com

# Idempotent calls: retried on refused connections, timeouts, 429 and 5xx (not on 4xx: a
# refused key or a bad request is a real failure).
call() {
  curl -sS --fail-with-body --retry 4 --retry-connrefused --retry-delay 5 --max-time 30 \
    -H "X-Auth-Token: $SCW_SECRET_KEY" -H "Content-Type: application/json" "$@"
}

job_id() {
  local ids count
  ids=$(call "$API/job-definitions?project_id=$SCW_PROJECT_ID&page_size=100" |
    jq -r --arg name "$1" '[.job_definitions[] | select(.name == $name) | .id] | join(" ")')
  count=$(wc -w <<<"$ids" | tr -d ' ')
  case "$count" in
    1) echo "$ids" ;;
    0) echo "Job definition $1 not found in project $SCW_PROJECT_ID" >&2; exit 1 ;;
    *) echo "$count job definitions named $1 in project $SCW_PROJECT_ID ($ids): keep the one in the OpenTofu state" >&2; exit 1 ;;
  esac
}

# Runs of a job definition that have not finished yet (queued, scheduled or running), as
# "id state created_at" lines, newest first.
pending_runs() {
  call "$API/job-runs?project_id=$SCW_PROJECT_ID&job_definition_id=$1&order_by=created_at_desc&page_size=50" |
    jq -r --arg id "$1" '.job_runs[] | select(.job_definition_id == $id)
      | select(.state == "queued" or .state == "scheduled" or .state == "running")
      | "\(.id) \(.state) \(.created_at)"'
}

# Starts a run and prints its id. Not retried blindly: starting twice would run twice. When the
# start call itself fails (the API timed out, as it did during a Scaleway incident), the run may
# still have been created: the newest run of the job created since the call is adopted.
start_run() {
  local id=$1 since run
  # A minute of margin for clock skew between the runner and Scaleway.
  since=$(jq -nr 'now - 60 | strftime("%Y-%m-%dT%H:%M:%S")')
  if run=$(curl -sS --fail-with-body --max-time 90 -X POST -H "X-Auth-Token: $SCW_SECRET_KEY" \
    -H "Content-Type: application/json" -d '{}' "$API/job-definitions/$id/start" | jq -er '.job_runs[0].id'); then
    echo "$run"
    return 0
  fi
  sleep 15
  run=$(call "$API/job-runs?project_id=$SCW_PROJECT_ID&job_definition_id=$id&order_by=created_at_desc&page_size=10" |
    jq -r --arg id "$id" --arg since "$since" \
      '[.job_runs[] | select(.job_definition_id == $id and .created_at[0:19] >= $since)][0].id // empty') || run=
  if [[ -n "$run" ]]; then
    echo "Start call failed but run $run was created: following it" >&2
    echo "$run"
    return 0
  fi
  echo "Could not start job $id (no run created). Scaleway status: $STATUS_URL" >&2
  return 1
}

# Starts a run and waits for its end.
run_job() {
  local name=$1 id=$2 run state out pending
  pending=$(pending_runs "$id") || pending=""
  if [[ -n "$pending" ]]; then
    echo "::warning::$name: $(wc -l <<<"$pending" | tr -d ' ') earlier run(s) not finished yet (they may hold the job's capacity):" >&2
    echo "$pending" >&2
  fi
  for _ in 1 2; do
    run=$(start_run "$id")
    echo "$name: run $run started"
    local waited=0 left_queue=0
    while :; do
      sleep 10
      waited=$((waited + 10))
      out=$(call "$API/job-runs/$run")
      state=$(jq -r '.state' <<<"$out")
      case "$state" in
        succeeded)
          echo "$name: succeeded"
          return 0
          ;;
        # States of the Serverless Jobs API (scaleway-sdk-go, jobs v1alpha1 JobRunState).
        queued) ;;
        scheduled | running) left_queue=1 ;;
        internal_error)
          echo "$name: $state on the platform side ($(jq -r '.error_message // "no message"' <<<"$out")), run $run" >&2
          break
          ;;
        failed | canceled)
          echo "$name: $state: $(jq -r '.error_message // "no message"' <<<"$out") (exit code $(jq -r '.exit_code // "-"' <<<"$out"))" >&2
          echo "Logs: Scaleway console > project > Serverless Jobs > $name > run $run" >&2
          exit 1
          ;;
        *)
          echo "$name: unexpected state '$state' (run $run)" >&2
          exit 1
          ;;
      esac
      if ((waited >= RUN_TIMEOUT_S)); then
        if ((left_queue == 0)); then
          # The platform never picked the run up: not a failure of the image. Stop the run so it
          # does not start hours later, after newer deploys.
          echo "::error::$name: run $run never left the queue in $RUN_TIMEOUT_S s. Scaleway did not schedule it (capacity or incident, see $STATUS_URL); the image was not tested. Re-run the deploy once the platform runs jobs again." >&2
          call -X POST -d '{}' "$API/job-runs/$run/stop" >/dev/null && echo "$name: run $run stopped" >&2 ||
            echo "$name: could not stop run $run: stop it in the Scaleway console" >&2
        else
          echo "$name: still $state after $RUN_TIMEOUT_S s (run $run)" >&2
        fi
        exit 1
      fi
    done
  done
  echo "$name: lost by the platform twice, giving up" >&2
  exit 1
}

migrate=$(job_id kwazat-migrate)
researcher=$(job_id kwazat-researcher)

for id in "$migrate" "$researcher"; do
  call -X PATCH -d "$(jq -n --arg image "$IMAGE" '{image_uri: $image}')" "$API/job-definitions/$id" >/dev/null
done
for id in "$migrate" "$researcher"; do
  current=$(call "$API/job-definitions/$id" | jq -r '.image_uri')
  [[ "$current" == "$IMAGE" ]] || { echo "Job $id still runs $current" >&2; exit 1; }
done
echo "Jobs now run $IMAGE"

run_job kwazat-migrate "$migrate"
run_job kwazat-researcher "$researcher"
