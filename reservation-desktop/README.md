# TourPulse Reservation Tracker — desktop application

Separate Windows tray app from TourPulse Quick EOD. The reservation-only backend and management dashboard are implemented in sql/tp-reservation-tracker-v1.sql and reservation-dashboard.html.

- Installed per Windows user; launches at sign-in and runs in the notification area. Close hides the window; the tray menu opens or exits the app.
- Reads the current OS account using Node's OS user API. Only a six-digit Windows username is accepted (leading zeroes preserved). The ID cannot be edited in the app.
- First launch requires the existing TourPulse four-digit PIN to authenticate the detected username. The refresh token is encrypted by Electron safeStorage (Windows DPAPI); the PIN is not saved. No service-role key is included.
- Site choice persists per Windows profile. MBO requires exactly 6 digits; SBR requires exactly 7. Press Enter or Log reservation. A request UUID is reused when retrying the same entry.
- Submissions are not represented as successful until acknowledged by TourPulse. Unconfirmed inputs remain on screen during the session. No reservation data is written to disk.
- The client expects authenticated POST /rest/v1/rpc/tp_log_reservation_v1 with p_site_key, p_reservation_number, and p_request_id; the server must derive marketer from auth.uid() and return {ok:true,duplicate:boolean}. The tracker has independent enrollment and records, initially seeded from the active MBO/SBR roster. A marketer can select either site. Site managers can see all reservation entries for their assigned site; TourPulse admins can see both sites. The first successful submission wins attribution for that site/reservation number. Quick EOD remains unchanged.

## Development
From the TourPulse repository:
```sh
cd reservation-desktop
npm install
npm run check
npm start
```

Local UI simulation (no actual records submitted, explicit demo banner):
```sh
npm run configure
npx electron . --demo
```

Build on Windows:
```sh
npm run dist
```

The Windows CI workflow builds and smoke-tests an installer on the feature branch. The installer isn't code-signed, and Windows or company IT policy may require approval before installation.
