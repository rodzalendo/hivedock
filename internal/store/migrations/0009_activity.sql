-- Who did what, and when. App state only; trimmed by the store.
CREATE TABLE activity (
	id      INTEGER PRIMARY KEY AUTOINCREMENT,
	at      TEXT NOT NULL,
	user    TEXT NOT NULL DEFAULT '',
	ip      TEXT NOT NULL DEFAULT '',
	action  TEXT NOT NULL,
	target  TEXT NOT NULL DEFAULT '',
	error   TEXT NOT NULL DEFAULT ''
);
