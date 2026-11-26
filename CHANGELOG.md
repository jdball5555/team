# Changelog

All notable changes to this project are listed here, newest first.
Versions follow [Semantic Versioning](https://semver.org): **major** for redesigns, **minor** for new features, **patch** for fixes.

Only versions with a saved snapshot are in the repository's history.

## [0.9.7] — 2026-11-26

### Added
- README screenshots of the dashboard and the schedule builder, and new team members and rosters screenshots
- Dashboard and rosters and staffing in the README's feature list

### Fixed
- The website sidebar showing v0.9.5 after the 0.9.6 release

## [0.9.6] — 2026-11-25

### Security
- Fixed a major back-end security hole: the database rules were wide open, so anyone with the app's public config, signed in or not, could read or change every store's data, including pay and HR notes. Now each store's data is open only to its own owners, ops leaders and team members, and each role gets only what it needs
- Team members see coworkers' names, titles and dates only (a roster kept up to date by Cloud Functions). Pay, notes, permits, HR records and other people's time off and availability are for owners, ops and leaders with the matching access level
- Leaders' access levels (Access Team Members, Access Schedule, Access Shift Board, Access Roster, Access Management) are checked by the rules too, not only hidden in the app, and only owners and ops can change them
- Owners and ops leaders see only the logins of their own stores, and bots can't change anything
- Passwords are no longer stored in the database: new logins set their own on first sign-in, and the saved password and store picker are gone from the sign-in page
- Rules tests (`firestore_tests/`, 128 checks) for each role's normal actions and each limit

### Changed
- Feedback moved to Axis Optic, my developer project: the in-app feedback page sends and lists tickets through its `feedback` function, and nothing feedback-related is left in Team's database
- New logins and stores are reported to Axis Optic for push alerts in Console, and `functions/console.js` gives Console its user list (real sign-in accounts only) and its Stores tab sign-in
- On the website, you stay signed in after closing the browser only if you check "Remember this device"

### Fixed
- Access changes made in the All Stores view could be saved to the wrong store

### Removed
- The old feedback functions and push code, and the developer list in `functions/.env`

## [0.9.5] — 2026-10-22

### Added
- Title journeys: a path of titles for each person, with an editor for leaders and a journey card in the phone app
- Promotions, with a push notification and a congratulations screen for the team member
- Push notifications on Android and iOS, sent by a scheduled Cloud Function
- CP-SAT scheduling backend (Google OR-Tools); the app keeps whichever schedule covers more
- Staffing calculator for how many people each part of the day needs
- Shift board layout customizer
- Store export: download a store's setup and team as a spreadsheet
- Store intro: a blueprint animation of the store plays while the app loads after sign-in
- Leader preview of the team member app
- Change name and change email from the account page
- Feedback from the other Axis apps into the same inbox

### Changed
- Owners see only the stores they own, with a team tile for each
- Sample store data uses new random names each time it is added
- New dropdowns and loading animation

### Fixed
- Roster tiles staying in sync with shift changes
- Settings layout overflowing on small screens

## [0.4.2] — 2026-10-13

### Added
- Schedule builder with weekly templates, positions and a coverage strip
- Automatic schedule building from availability, time off and labor rules
- AI instructions for reworking the schedule (Gemini API)
- Roster, team and member detail pages, with titles, tags and access levels
- Shift boards
- Training reviews and checklists
- Team member phone app: home, my schedule, shift board, roster and team
- Sign-in with Firebase Authentication and data in Cloud Firestore
- Feedback page
- App icon and light and dark themes

[0.9.5]: https://github.com/jdball5555/axis-optic-team/compare/v0.4.2...v0.9.5
[0.4.2]: https://github.com/jdball5555/axis-optic-team/releases/tag/v0.4.2
