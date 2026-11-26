# Axis Optic: Team — Scheduling & Shift Operations

A scheduling and shift-operations platform for quick-service restaurants, built with Flutter and Firebase. Leaders build the week's schedule, run the shift and track training, and team members see their schedule and shifts on their phones.

**Live site:** [team.axisoptic.com](https://team.axisoptic.com) (invite only)

## Overview

Axis Team handles a restaurant's people operations in one place. The web app is for owners and leaders: building schedules from templates, managing the roster, running shift boards and following each person's training and promotions. The same codebase runs as a phone app for team members, showing their schedule, the shift board and their progress. Several stores can be run from one login.

| Dashboard | Team members |
| --- | --- |
| ![Dashboard](docs/screenshots/dashboard.png) | ![Team members](docs/screenshots/team-members.png) |
| **Rosters and staffing** | **Schedule builder** |
| ![Rosters and staffing](docs/screenshots/rosters.png) | ![Schedule builder](docs/screenshots/schedule.png) |

Screenshots show test stores filled with made-up sample data.

## Features

- **Dashboard.** Average tenure, how many hires the rosters are short, and the team broken down by working time, position, designation, permits and years at the store, for one store or all of them.
- **Schedule builder.** Weekly schedules built from per-day templates of positions and time slots, on an hour-by-hour timeline with a coverage strip showing where the day is short or overstaffed, and labor, needed and open hours for the day and week.
- **Automatic scheduling.** A local algorithm fills the week from availability, time off, labor rules (rest gaps, curfews for minors, days in a row) and each person's habits. An optional CP-SAT solver (Google OR-Tools) finds an optimal schedule, and the app keeps whichever covers more.
- **AI instructions.** Managers can type requests like "Jordan needs 1 hour of admin after his truck shift" and the schedule is reworked around them, using the Gemini API.
- **Roster and team.** A searchable team list with titles, training checklists, positions, tags, designations, working times, average shifts and pay, plus availability, time off requests and member details, with access levels for each leader.
- **Rosters and staffing.** Each part of the day (daytime and night, by position) shows its staff, their shifts per week and whether the shifts it needs are covered.
- **Shift boards.** A live board of who is on which position, with a customizable layout.
- **Training and title journeys.** Training reviews and checklists for new hires, and a path of titles each person works through. Promotions send the team member a push notification and a congratulations screen.
- **Team member app.** My schedule, the shift board, the roster and the person's own journey, on Android and iOS.
- **Multiple stores.** Owners switch between stores and see each one's team at a glance.
- **Store export.** Download a store's whole setup and team as a spreadsheet.
- **Feedback.** Bug reports and ideas go to my Axis Optic inbox (answered in Console, my developer app), with replies shown back to the person in the app.

## Built with

- [Flutter](https://flutter.dev) (Dart) for web, Android and iOS, with Riverpod and go_router
- Firebase: Authentication, Cloud Firestore, Cloud Messaging, Cloud Functions (Node.js) and Hosting
- Python, FastAPI and Google OR-Tools (CP-SAT) for the optional scheduling backend
- Google Gemini API, for the AI scheduling instructions

## Project structure

```
lib/
  main.dart            app entry point
  core/                router, theme, version, staffing calculator
  models/              data classes (users, schedules, store settings, title journeys)
  providers/           Riverpod state
  services/            Firestore, push notifications, store export, sample data
  ui/views/            web screens (dashboard, schedule, rosters, settings, ...)
  ui/views/schedule/   schedule engine, AI scheduler, templates, shift dialogs
  ui/mobile/           team member phone app
  ui/widgets/          shared widgets
functions/
  index.js             Cloud Functions: scheduled push notifications, account email changes, team roster and login lists, new login and store alerts to Axis Optic
  console.js           admin connection for Console, my Axis Optic developer app
firestore.rules        database security rules
firestore_tests/       tests for the security rules (Firestore emulator)
backend/               CP-SAT scheduling service (FastAPI), see backend/README.md
tools/store_intros/    builds the sign-in blueprint animations
tools/                 account audit and roster / login list rebuild scripts
test/                  widget and unit tests
```

## Running locally

The Firebase config in this repository is a placeholder, so the app needs a Firebase project of your own:

1. Install the [Flutter SDK](https://docs.flutter.dev/get-started/install).
2. Create a Firebase project and run `flutterfire configure` to replace `lib/firebase_options.dart` and generate the platform config files.
3. Run `flutter pub get`, then `flutter run -d chrome`.
4. To use the AI instructions, pass your own key: `flutter run -d chrome --dart-define=GEMINI_API_KEY=your_key`. No key is included in the repository.

The scheduling backend is optional. See [backend/README.md](backend/README.md) to run it, and build the app with `--dart-define=SCHEDULE_BACKEND_URL=...` to use it.

Run tests with `flutter test`. The database rules tests run with `npm install && npm test` in `firestore_tests/` (needs Java for the Firestore emulator).

## Security

The Firestore rules give each login only what its role needs:

- **Owners and ops leaders** run their own stores and nothing else. They see and manage only their stores' logins, and can't give anyone a store they don't own or make a developer. Bots can look but not change anything.
- **Team members** see their store's schedules, settings and the team roster (names, titles and dates only), plus their own record, time off and availability. Pay, notes, permits, HR records and coworkers' time off stay private.
- **Leaders** are team members whose access levels open more: Access Team Members (full team records and HR), Access Schedule (schedules, time off and availability), Access Shift Board, Access Roster and Access Management (store settings and portal links). Only owners and ops can change access levels.
- Passwords are never stored in the database; new logins set their own on first sign-in.

The roster and each store's login list are copies that Cloud Functions keep up to date, so the rules never have to expose a full record to show a name. The rules tests in `firestore_tests/` check that the app's normal actions are allowed for each role and that each of these limits holds.

## Deployment

```bash
flutter build web --release
firebase deploy --only hosting
firebase deploy --only functions,firestore:rules
```

On macOS you can also double-click `deploy_team_website.command` or `deploy_notifications.command`.

## How it was built

This project was built with AI-assisted development. I designed the app and directed the work, and I used **Claude** (Anthropic) and **Gemini** in **Google Antigravity** to write and iterate on the code. The commit history was rebuilt from dated snapshots of the project, so it shows how the app changed over time.

All names, stores and schedules in the sample data and tests are made up.

## Status

**Current version: 0.9.7.** In active development. See the [changelog](CHANGELOG.md) for version history.

## License

The source code is available under the [MIT License](LICENSE). The Axis Optic and Axis Team names, logos and product designs are not covered by the license and may not be reused.
