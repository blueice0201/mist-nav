import { test } from "node:test";
import assert from "node:assert/strict";
import { categoryAtScroll, idleScrollBoundary, pushScrollBoundary, restoreWorkspaceSelection, workspaceNeighbors } from "../src/lib/workspace-scroll";

test("the current category follows the viewport, including the first and last sections", () => {
  const sections = [{ category: 10, offset: 160 }, { category: 20, offset: 480 }, { category: "uncategorized" as const, offset: 900 }];
  assert.equal(categoryAtScroll(0, 600, sections), 10);
  assert.equal(categoryAtScroll(455, 600, sections), 10);
  assert.equal(categoryAtScroll(456, 600, sections), 20);
  assert.equal(categoryAtScroll(600, 600, sections), "uncategorized");
  assert.equal(categoryAtScroll(0, 0, sections), 10);
  assert.equal(categoryAtScroll(0, 0, []), null);
});

test("reaching a scroll boundary arms the handoff without advancing on continued momentum", () => {
  const arrival = pushScrollBoundary(idleScrollBoundary, { time: 0, towardEdge: true, atEdge: false, reachingEdge: true });
  assert.equal(arrival.advance, false);
  assert.ok(arrival.boundary.armed);

  let boundary = arrival.boundary;
  for (const time of [30, 60, 170, 280, 390]) {
    const momentum = pushScrollBoundary(boundary, { time, towardEdge: true, atEdge: true, reachingEdge: true });
    assert.equal(momentum.advance, false);
    boundary = momentum.boundary;
  }
  const next = pushScrollBoundary(boundary, { time: 610, towardEdge: true, atEdge: true, reachingEdge: true });
  assert.equal(next.advance, true);
  assert.equal(next.boundary.armed, false);
});

test("a scroll against an already visible edge pauses first, and reversing clears the pause", () => {
  const edge = { atEdge: true, reachingEdge: true };
  const first = pushScrollBoundary(idleScrollBoundary, { ...edge, time: 0, towardEdge: true });
  assert.equal(first.advance, false);
  const reverse = pushScrollBoundary(first.boundary, { ...edge, time: 250, towardEdge: false });
  assert.equal(reverse.boundary.armed, false);
  const next = pushScrollBoundary(reverse.boundary, { ...edge, time: 500, towardEdge: true });
  assert.equal(next.advance, false);
  assert.equal(pushScrollBoundary(next.boundary, { ...edge, time: 740, towardEdge: true }).advance, true);
});

test("a separate touch swipe can advance, but a swipe that started in the list cannot", () => {
  const edge = { atEdge: true, reachingEdge: true, towardEdge: true };
  const arrival = pushScrollBoundary(idleScrollBoundary, { ...edge, time: 0, freshGesture: false });
  assert.equal(arrival.advance, false);
  assert.equal(pushScrollBoundary(arrival.boundary, { ...edge, time: 50, freshGesture: false }).advance, false);
  assert.equal(pushScrollBoundary(arrival.boundary, { ...edge, time: 50, freshGesture: true }).advance, true);
});

test("scroll navigation follows the enabled module order in both directions", () => {
  const all = { certificates: true, notes: true };
  assert.deepEqual(workspaceNeighbors("sites", all), { previous: null, next: "certificates" });
  assert.deepEqual(workspaceNeighbors("certificates", all), { previous: "sites", next: "notes" });
  assert.deepEqual(workspaceNeighbors("notes", all), { previous: "certificates", next: null });
});

test("scroll navigation skips disabled modules and stops at the first and last page", () => {
  const notesOnly = { certificates: false, notes: true };
  assert.deepEqual(workspaceNeighbors("sites", notesOnly), { previous: null, next: "notes" });
  assert.deepEqual(workspaceNeighbors("notes", notesOnly), { previous: "sites", next: null });
  assert.deepEqual(workspaceNeighbors("certificates", notesOnly), { previous: null, next: null });

  const certificatesOnly = { certificates: true, notes: false };
  assert.deepEqual(workspaceNeighbors("sites", certificatesOnly), { previous: null, next: "certificates" });
  assert.deepEqual(workspaceNeighbors("certificates", certificatesOnly), { previous: "sites", next: null });
  assert.deepEqual(workspaceNeighbors("sites", { certificates: false, notes: false }), { previous: null, next: null });
});


test("workspace selection restores only existing categories and permitted modules", () => {
  const categories = [{ id: 5 }, { id: 9 }];
  const access = { certificates: true, notes: true };
  assert.equal(restoreWorkspaceSelection("9", categories, access), 9);
  assert.equal(restoreWorkspaceSelection("uncategorized", [], access), "uncategorized");
  assert.equal(restoreWorkspaceSelection("certificates", categories, access), "certificates");
  assert.equal(restoreWorkspaceSelection("notes", categories, access), "notes");
  assert.equal(restoreWorkspaceSelection("certificates", categories, { ...access, certificates: false }), null);
  assert.equal(restoreWorkspaceSelection("notes", categories, { ...access, notes: false }), null);
  for (const invalid of [null, "", "3", "0", "09", " 9", "9e0", "9.0", "sites"]) {
    assert.equal(restoreWorkspaceSelection(invalid, categories, access), null);
  }
});
