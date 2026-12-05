# Changelog

## 1.1.0 — released

- Rebranded the app as Softly Forward across the interface, package metadata, desktop identity, PWA, icons, and documentation; preserved existing local data and legacy backup import.
- Added editable routine blocks and adaptive planning that reallocates time only within the active block, reserves calendar events, and leaves elapsed blocks unchanged.
- Added task Inbox, checklists/subtasks, effort estimates, goals and milestones, Markdown notes, advanced recurrence, search, and recoverable archive/trash with task version history.
- Added migration and persistence tests for the new planning and project data.
- Added a Settings page for system/custom appearance, Light/Dark/Dracula themes, five palettes for both Light and Dark, reminders, and Finish Day time.
- Added quick count and manual time logging for independent habits from the top bar.
- Added configurable habit icons, live header refresh after habit changes, and a collapsible sidebar.
- Added rename actions for Life Areas, projects, tasks, routines, and habits.
- Prevented renaming an already completed task from creating a new completion for the current day.
- Updated color tokens and component surfaces to keep the dark themes consistent.
- Added a dedicated Android phone shell, bottom navigation, compact navigation drawer, opt-in soft blur, and a focused Mood / Journal check-in sheet.
- Added Focus modes, notebooks and Markdown notes, independent habits, daily journal review, local sound cues and ambience, optional Google sync, and device reminder settings.
- Added a consistent Softly Forward identity for desktop, Android, and web previews while retaining the legacy local data location for upgrades.
- Published a Fedora Linux x86_64 RPM and an Android ARM64 preview APK. The APK is signed with the standard Android debug key for testing; production Android releases require a release keystore.

## 0.1.0 — initial Linux release

- Fedora x86_64 desktop package (RPM) built with Tauri.
- Offline-first Today, Life Areas, routines, tasks, projects, habits, calendar, journal, archive, and JSON backup workflows.
- Local time tracking, desktop reminders, and dark mode.
- Versioned GitHub Releases include the RPM installer and SHA-256 checksum.
