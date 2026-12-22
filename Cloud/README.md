# FieldScout API v1

FieldScout publishes an event's current team summaries to a team-operated Cloudflare Worker with a D1 database. Use one lead computer per team and event. External apps can read the published summaries while the lead computer is offline. The timestamp indicates when the snapshot last changed.

## Set up a server

Run these commands from the Cloud directory with Node 24 and a Cloudflare account authorized to deploy Workers and D1. Use a private terminal. For local tests without an account, run `npm test` inside the sibling Windows directory. Those tests use SQLite and synthetic credentials.

1. Run `npx wrangler@4 login` and `npx wrangler@4 d1 create fieldscout`.
2. Copy the returned database ID into the `database_id` field in your local wrangler.toml. Keep the binding named `DB`.
3. Create the tables and provision the lead. Substitute your team's number for 8324.

```sh
npx wrangler@4 d1 execute fieldscout --remote --file schema.sql
node provision.mjs 8324 > provision.sql
npx wrangler@4 d1 execute fieldscout --remote --file provision.sql
npx wrangler@4 deploy
```

The provisioning command displays a publisher credential once on standard error. Store it in a password manager. Only its digest goes into provision.sql. Running the provisioning and SQL steps again replaces that team's publisher credential. Previously issued reader keys remain valid until revoked separately. Never give an integration the publisher credential.

Use the HTTPS origin printed by deployment, without a path. The server keeps the latest snapshot for each team and event, plus key digests, names and usage timestamps. Disconnecting a desktop removes its local account settings. To stop an integration, revoke its key before disconnecting. Revocation cannot recall previously downloaded data.

## Competition workflow

1. Scan into FieldScout or import a CSV exported from Google Sheets. Check that the team and scoring roles are correct. Use one sheet per event. Resolve duplicate team/match pairs before publishing. **Keep Both** counts both observations in the existing analytics.
2. In **Settings → Integrations**, enter your trusted server origin, event code (such as `2026demo`) and publisher credential. Use 1–48 lowercase letters, digits, underscores or hyphens. Check the displayed publisher team and event. The credential stays in macOS Keychain or Electron's encrypted local storage on Windows.
3. Select **Sync now** to replace the entire event summary, including removing teams missing from the sheet. An empty sheet publishes an empty event. Automatic sync is opt-in on each connection.
4. Generate a named key per consumer. Copy it immediately. **Refresh** shows when each key was last used. **Regenerate** replaces a key immediately. If the response is lost, refresh the list and regenerate the affected key.
5. If the connection drops, keep scanning. Automatic sync retries after about 30 seconds while the app is open. The saved sheet and last acknowledged edit time identify pending work across restarts. Returning online publishes the latest saved state. Finish syncing before switching events or replacing the sheet. Importing a CSV, resetting the sheet or restoring a backup requires reconnecting before that sheet can publish.
6. A revision conflict pauses automatic uploads. Compare the local and remote data and have the designated lead reconnect only when ready to replace the remote summaries. There is no automatic merge.

## Reader contract

Send a read-only key as an HTTP bearer credential over HTTPS. Keep it on the consuming service's server. Avoid URLs, browser bundles, screenshots and logs. Keep credentials in your secret store. The following shell examples expect `FIELDSCOUT_URL` and `FIELDSCOUT_READ_KEY` in the environment.

```sh
curl -fsS -H "Authorization: Bearer $FIELDSCOUT_READ_KEY" "$FIELDSCOUT_URL/v1/events"
curl -fsS -H "Authorization: Bearer $FIELDSCOUT_READ_KEY" "$FIELDSCOUT_URL/v1/events/2026demo/teams"
curl -fsS -H "Authorization: Bearer $FIELDSCOUT_READ_KEY" "$FIELDSCOUT_URL/v1/events/2026demo/teams/8324"
```

- `GET /v1/events` returns `owner` and an `events` array of event codes, revisions and UTC update times. A reader sees only its assigned event after first publication.
- `GET /v1/events/{event}/teams` returns the example below.
- `GET /v1/events/{event}/teams/{number}` returns the same metadata with a single `team` object in place of `teams`.

```json
{
  "owner": 8324,
  "event": "2026demo",
  "revision": 1,
  "updatedAt": "2026-01-01T12:00:00.000Z",
  "teams": [{
    "teamNumber": 8324,
    "matches": 1,
    "projectedEPA": 65,
    "averageOffense": 65,
    "averageAuto": 25,
    "averageTeleop": 20,
    "averageEndgame": 20,
    "averageDefense": 4,
    "breakdownRate": 1
  }]
}
```

The owner is the scouting organization. Each team number identifies a robot being scouted. Offense and phase values are points per observation, defense uses the sheet's rating scale, and breakdown rate is a fraction from 0 to 1. Projected EPA uses FieldScout's recency weighting and event average. Raw QR data, notes, flags, initials and individual match details stay on the lead's computer.

## Publisher contract

Use the publisher bearer credential and JSON request bodies. All routes below start with `/v1/events/{event}`.

| Method and path | Behavior |
| --- | --- |
| PUT /snapshot | Send `{"revision":0,"teams":[]}` with the current revision from GET /v1/events, or zero for a new event. Supply up to 1,000 unique team objects in the format above. Returns revision and updatedAt. Identical retries preserve the revision. |
| GET /keys | Returns a keys array with id, name, createdAt and nullable lastUsedAt. |
| POST /keys | Send `{"name":"Pit display"}` with a name of 1–64 characters. Returns the new secret in key once. |
| POST /keys/{id} | Send `{}` to rotate the key and receive a replacement. |
| DELETE /keys/{id} | Revoke the key immediately. Returns its id. |

Successful requests return HTTP 200. Errors contain an error string. HTTP 400 indicates invalid data, 401 invalid credentials, 403 insufficient scope, 404 missing event, team or key, 409 a conflicting revision and 413 an oversized request. Retry transient network failures with backoff. Never automatically overwrite a conflicting revision.
