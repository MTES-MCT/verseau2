#!/usr/bin/env bash

# Runs after the buildpack sets PATH, before clamd loads the database. The
# periodic FreshClam daemon starts later, so only one updater runs here.
refresh_stale_signatures() (
    max_age_hours="${SIGNATURE_MAX_AGE_HOURS-@DEFAULT_SIGNATURE_MAX_AGE_HOURS@}"
    if ! [[ "$max_age_hours" =~ ^0*([1-9][0-9]?)$ ]]; then
        return 0 # The app reports invalid configuration at startup.
    fi
    max_age_hours="${BASH_REMATCH[1]}"
    if (( max_age_hours > @SIGNATURE_MAX_AGE_HOURS_LIMIT@ )); then
        return 0
    fi

    # --version reads the daily database header without loading the engine.
    if version="$(clamscan --version --database="${HOME}/clamav/data")" &&
        [[ "$version" == ClamAV\ */*/* ]]; then
        signature_date="${version##*/}"
        # GNU date does not accept a weekday before this ctime date.
        if updated_at="$(LC_ALL=C date -u -d "${signature_date#* }" +%s)" &&
            now="$(date -u +%s)" &&
            (( now >= updated_at && now - updated_at < max_age_hours * 3600 )); then
            return 0
        fi
    fi

    printf '%s\n' '{"event":"signature_startup_refresh","status":"started"}'
    if timeout -k 5 120 freshclam --stdout --config-file="${HOME}/clamav/conf/freshclam-startup.conf"; then
        printf '%s\n' '{"event":"signature_startup_refresh","status":"finished"}'
    else
        status=$?
        printf '{"event":"signature_startup_refresh","status":"failed","exitCode":%d}\n' "$status" >&2
        # Allow the periodic updater to recover. Requests still require fresh
        # signatures from clamd, even when the startup refresh fails.
    fi
)

if [[ "${CONTAINER%-*}" == scanner && "${CLAMAV_START:-1}" == 0 &&
    -z "${CLAMD_DISABLE_DAEMON:-}" && -z "${FRESHCLAM_DISABLE_DAEMON:-}" ]]; then
    refresh_stale_signatures
fi
