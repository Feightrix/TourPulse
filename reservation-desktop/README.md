# TourPulse Reservation Tracker — desktop application

Separate Windows tray app from TourPulse Quick EOD. The reservation-only backend and management dashboard are implemented in sql/tp-reservation-tracker-v1.sql and reservation-dashboard.html.

- Installed per Windows user; launches at sign-in and runs in the notification area. Close hides the window; the tray menu opens or exits the app.
- The first launch asks the marketer to enter their six-digit numeric employee ID (leading zeroes preserved). The verified ID is remembered per Windows user profile, including after a restart. The Change employee control clears the saved identity and sign-in.
- First launch requires the existing TourPulse four-digit PIN to verify the entered employee ID. The refresh token is encrypted by Electron safeStorage (Windows DPAPI); the PIN is not saved. No service-role key is included. If a session expires, the ID remains prefilled; only PIN verification is needed again.
- Site choice persists per Windows profile. MBO requires exactly 6 digits; SBR requires exactly 7. Check Booked to require a TID; leave unchecked for an unbooked reservation. Press Enter or Log reservation. A request UUID is reused when retrying the same entry and booking details. A previously logged reservation can be marked booked later only by the marketer currently credited for it. The app never overwrites an existing different TID.
- Submissions are not represented as successful until acknowledged by TourPulse. Unconfirmed inputs remain on screen during the session. No reservation data is written to disk.
- The client expects authenticated POST /rest/v1/rpc/tp_log_reservation_v1 with p_site_key, p_reservation_number, and p_request_id; the server must derive marketer from auth.uid() and return {ok:true,duplicate:boolean}. The tracker has independent enrollment and records, initially seeded from the active MBO/SBR roster. A marketer can select either site. Site managers can see all reservation entries for their assigned site; TourPulse admins can see both sites. The first successful submission wins attribution for that site/reservation number. Quick EOD remains unchanged.

## Control export

From the Reservation Tracker dashboard, select the site and date range (Today is selected by default), then click Export Excel. The .xlsx file contains every reservation in the selected site/date range regardless of the visible dashboard page or marketer/search filters. The eight columns are Reservation Number, Marketer, Employee ID, Site, Logged Date (ET), Logged Time (ET), Booked, and TID. Legacy reservations without a collected booking status show Not recorded. Identifiers are stored as text to retain leading zeroes. The export respects manager/admin site permissions and refuses more than 10,000 rows rather than truncating. Nothing is automatically sent to Control.

The web dashboard and desktop app use the existing TourPulse compass logo and teal palette.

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

The Windows CI workflow builds and smoke-tests an installer on the feature branch and main. The installer isn't code-signed, and Windows or company IT policy may require approval before installation.
