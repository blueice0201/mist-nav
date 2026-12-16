import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("selected note sorts ignore drag weights, including notes added afterwards", async () => {
  process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "mist-note-sort-")), "vault.db");
  const { register, sessionFor, lockSession } = await import("../src/server/auth");
  const { db } = await import("../src/server/db");
  const { listNotes, reorderNotes } = await import("../src/server/notes");
  const token = await register({ username: "owner", password: "note-sort-password-2026", spaceName: "Space", spaceIcon: "mist", spaceDescription: "" }, true);
  try {
    const userId = sessionFor(token)!.userId;
    const insert = db().$client.prepare("INSERT INTO notes (user_id, body, title, weigh, created_at, updated_at, pinned) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const pinned = Number(insert.run(userId, "pinned", "m", 0, 1, 1, 1).lastInsertRowid);
    const older = Number(insert.run(userId, "older", "b", 50000, 4000, 1000, 0).lastInsertRowid);
    const middle = Number(insert.run(userId, "middle", "a", 10000, 2000, 3000, 0).lastInsertRowid);
    const fresh = Number(insert.run(userId, "fresh", "c", 0, 1000, 5000, 0).lastInsertRowid);
    const ids = (sort: "updated" | "created" | "title" | "weigh") => listNotes(userId, { sort }).items.map((note) => note.id);

    assert.deepEqual(ids("updated"), [pinned, fresh, middle, older]);
    assert.deepEqual(ids("created"), [pinned, older, middle, fresh]);
    assert.deepEqual(ids("title"), [pinned, middle, older, fresh]);

    reorderNotes(userId, [older, middle, fresh]);
    const weighOf = db().$client.prepare("SELECT weigh FROM notes WHERE id = ?").pluck();
    assert.deepEqual([older, middle, fresh].map((id) => weighOf.get(id)), [30, 20, 10]);
    assert.deepEqual(ids("updated"), [pinned, fresh, middle, older]);
    assert.deepEqual(ids("created"), [pinned, older, middle, fresh]);
    assert.deepEqual(ids("title"), [pinned, middle, older, fresh]);
    assert.deepEqual(ids("weigh"), [pinned, older, middle, fresh]);

    const added = Number(insert.run(userId, "added", "d", 0, 9000, 9000, 0).lastInsertRowid);
    assert.deepEqual(ids("updated"), [pinned, added, fresh, middle, older]);
    assert.deepEqual(ids("created"), [pinned, added, older, middle, fresh]);
    assert.deepEqual(ids("title"), [pinned, middle, older, fresh, added]);
    const pinnedFirst = Number(insert.run(userId, "pinned-first", "a", 5, 50, 8000, 1).lastInsertRowid);
    assert.deepEqual(ids("title"), [pinnedFirst, pinned, middle, older, fresh, added]);
    assert.deepEqual(ids("updated"), [pinnedFirst, pinned, added, fresh, middle, older]);
    assert.deepEqual(ids("created"), [pinnedFirst, pinned, added, older, middle, fresh]);
    assert.deepEqual(ids("weigh"), [pinnedFirst, pinned, older, middle, fresh, added]);

    db().$client.prepare("DELETE FROM notes WHERE user_id = ?").run(userId);
    const inserted: number[] = [];
    for (let index = 0; index < 21; index += 1) {
      inserted.push(Number(insert.run(userId, `page ${index}`, `p${index}`, (21 - index) * 100, 100, 10_000 + index, 0).lastInsertRowid));
    }
    const first = listNotes(userId, { sort: "updated" });
    const second = listNotes(userId, { sort: "updated", cursor: first.nextCursor ?? undefined });
    assert.deepEqual([...first.items, ...second.items].map((note) => note.id), [...inserted].reverse());
    assert.equal(second.nextCursor, null);

    db().$client.prepare("DELETE FROM notes WHERE user_id = ?").run(userId);
    const pinnedTitles = Array.from({ length: 20 }, (_, index) => Number(insert.run(userId, `pinned ${index}`, `a${String(index).padStart(2, "0")}`, 0, 1, 1, 1).lastInsertRowid));
    const loose = Number(insert.run(userId, "loose", "b", 0, 2, 2, 0).lastInsertRowid);
    const titlePage = listNotes(userId, { sort: "title" });
    const titleNext = listNotes(userId, { sort: "title", cursor: titlePage.nextCursor ?? undefined });
    assert.deepEqual([...titlePage.items, ...titleNext.items].map((note) => note.id), [...pinnedTitles, loose]);
    assert.equal(titleNext.nextCursor, null);
  } finally {
    lockSession(token);
  }
});
