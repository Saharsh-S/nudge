# 12: Backups

**Goal:** Never lose your data.

**Needs:** 11 passed

## Build
- A daily database backup, keeping the last 14
- Restore, full export and "Delete all my data," each with clear confirmation
- Backup and restore that close the database first, because Windows locks open files
- A readable log with no message text

## Not yet
- Cloud sync

## Done when
- [x] A backup has been restored successfully in a test
- [x] Delete removes the database, backups and saved API key
- [ ] Works on both Mac and Windows *(uses Node `fs`/`path` and closes SQLite before file copy/swap/delete; not yet run on real Mac/Windows desktop)*

## Try it
1. Restore yesterday's backup into a test copy.
