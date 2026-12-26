# Changelog

## 1.3.4

- **Check now for HiveDock itself.** Click the version number in the sidebar, or at the top on a phone, to look for a new release right away. It also shows when it last checked.
- A tab you leave open now notices new HiveDock releases without a reload.
- Fixed: if the check for a new HiveDock version failed, the app said "Up to date". It now says the check failed and why.

## 1.3.3

### Updates you can follow, and undo

- **Live progress for every stack:** waiting, pulling with a percentage, restarting, checking. It stays correct when you refresh or open HiveDock on another device.
- **Undo.** HiveDock keeps the exact old image for 7 days and one click puts it back. This restores the app, not its data, so a database already changed by the new version needs a backup.
- **Health check after each update.** An update counts as done only when the containers stay healthy.
- **Clear failures** with the reason, the log, and Retry. If HiveDock restarts halfway, the update is marked as interrupted.
- Fixed: "Update all" could show unfinished stacks as up to date, or stop showing progress after the first one finished.
- Fixed: the Updates page said "Everything up to date" before anything had been checked.
- Fixed: updating two images in the same compose file could fail on the second.

### Easier every day

- **Save & Deploy** in one click, and a warning before you lose unsaved changes.
- Search stacks, and filter by updates, drift, or not running.
- A message when a deploy or update finishes, wherever you are in the app.
- Phone layout with a bottom tab bar. You can add HiveDock to your home screen.
- More of the app is translated into Polish, German, Spanish, and French.
- Fixed: some text used the wrong font.

### Trying it out

- [Online demo](https://rodzalendo.github.io/hivedock/) with made-up data.
- [Guide for Dockge users](docs/COMING-FROM-DOCKGE.md): run both side by side.
