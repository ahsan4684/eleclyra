/** Immutable editing operations on a block program. A "list key" names one slot: setup, loop, or `<blockId>:<branch>`. */
import { BLOCK_LIMITS, childLists, nextId, type Program, type Stmt } from './model.ts';

export type ListKey = 'setup' | 'loop' | `${number}:${'then' | 'else' | 'body'}`;

export interface Location {
  key: ListKey;
  index: number;
  stmt: Stmt;
}

/** All blocks with their place, in the order they appear on screen. */
export function locations(p: Program): Location[] {
  const out: Location[] = [];
  const walk = (list: Stmt[], key: ListKey) => {
    list.forEach((stmt, index) => {
      out.push({ key, index, stmt });
      for (const c of childLists(stmt)) walk(c.list, `${stmt.id}:${c.branch}`);
    });
  };
  walk(p.setup, 'setup');
  walk(p.loop, 'loop');
  return out;
}

export const locate = (p: Program, id: number): Location | undefined => locations(p).find((l) => l.stmt.id === id);

export const countBlocks = (p: Program): number => locations(p).length;

export function getList(p: Program, key: ListKey): Stmt[] | null {
  if (key === 'setup' || key === 'loop') return p[key];
  const [id, branch] = key.split(':') as [string, 'then' | 'else' | 'body'];
  const owner = locate(p, Number(id))?.stmt;
  if (!owner) return null;
  return childLists(owner).find((c) => c.branch === branch)?.list ?? null;
}

/** How deeply a list is nested: setup and loop are 1. */
export function listDepth(p: Program, key: ListKey): number {
  if (key === 'setup' || key === 'loop') return 1;
  const owner = locate(p, Number(key.split(':')[0]));
  return owner ? listDepth(p, owner.key) + 1 : 1;
}

/** Number of nested list levels a block brings with it (0 for a simple block). */
function height(s: Stmt): number {
  const kids = childLists(s);
  if (kids.length === 0) return 0;
  return 1 + Math.max(0, ...kids.flatMap((c) => c.list.map(height)));
}

function mapList(list: Stmt[], key: ListKey, target: ListKey, fn: (l: Stmt[]) => Stmt[]): Stmt[] {
  const mapped = key === target ? fn(list) : list;
  let changed = mapped !== list;
  const out = mapped.map((s) => {
    const next = mapChildren(s, target, fn);
    if (next !== s) changed = true;
    return next;
  });
  return changed ? out : list;
}

function mapChildren(s: Stmt, target: ListKey, fn: (l: Stmt[]) => Stmt[]): Stmt {
  if (s.kind === 'if') {
    const then = mapList(s.then, `${s.id}:then`, target, fn);
    const els = s.else ? mapList(s.else, `${s.id}:else`, target, fn) : null;
    return then === s.then && els === s.else ? s : { ...s, then, else: els };
  }
  if (s.kind === 'repeat' || s.kind === 'while' || s.kind === 'for') {
    const body = mapList(s.body, `${s.id}:body`, target, fn);
    return body === s.body ? s : { ...s, body };
  }
  return s;
}

function updateList(p: Program, key: ListKey, fn: (l: Stmt[]) => Stmt[]): Program {
  return {
    variables: p.variables,
    setup: mapList(p.setup, 'setup', key, fn),
    loop: mapList(p.loop, 'loop', key, fn),
  };
}

/** Why this block cannot be put into that slot, or null when it can. */
export function insertProblem(p: Program, key: ListKey, stmt: Stmt, moving = false): string | null {
  if (!getList(p, key)) return 'That slot no longer exists.';
  if (!moving) {
    const size = countBlocks({ variables: [], setup: [stmt], loop: [] });
    if (countBlocks(p) + size > BLOCK_LIMITS.maxBlocks) return `A program can have ${BLOCK_LIMITS.maxBlocks} blocks at most.`;
  }
  if (listDepth(p, key) + height(stmt) > BLOCK_LIMITS.maxDepth) return 'Blocks are nested too deeply.';
  return null;
}

export function insertAt(p: Program, key: ListKey, index: number, stmt: Stmt): Program {
  if (insertProblem(p, key, stmt)) return p;
  return updateList(p, key, (l) => {
    const at = Math.max(0, Math.min(index, l.length));
    return [...l.slice(0, at), stmt, ...l.slice(at)];
  });
}

export function removeBlock(p: Program, id: number): Program {
  const at = locate(p, id);
  return at ? updateList(p, at.key, (l) => l.filter((s) => s.id !== id)) : p;
}

/** True when the slot is the block itself or anything inside it. */
export function isInside(p: Program, key: ListKey, id: number): boolean {
  if (key === 'setup' || key === 'loop') return false;
  const owner = Number(key.split(':')[0]);
  if (owner === id) return true;
  const at = locate(p, owner);
  return at ? isInside(p, at.key, id) : false;
}

/** Moves a block to `index` of a slot (index counted before the block is taken out). */
export function moveTo(p: Program, id: number, key: ListKey, index: number): Program {
  const from = locate(p, id);
  if (!from || isInside(p, key, id) || insertProblem(p, key, from.stmt, true)) return p;
  let target = index;
  if (from.key === key && index > from.index) target -= 1;
  if (from.key === key && target === from.index) return p;
  const removed = removeBlock(p, id);
  return updateList(removed, key, (l) => {
    const at = Math.max(0, Math.min(target, l.length));
    return [...l.slice(0, at), from.stmt, ...l.slice(at)];
  });
}

export function moveBy(p: Program, id: number, delta: -1 | 1): Program {
  const at = locate(p, id);
  const list = at && getList(p, at.key);
  if (!at || !list) return p;
  const next = at.index + delta;
  if (next < 0 || next >= list.length) return p;
  return moveTo(p, id, at.key, delta === 1 ? next + 1 : next);
}

/** Puts the block at the end of the if/repeat/while just above it. */
export function indent(p: Program, id: number): Program {
  const at = locate(p, id);
  const list = at && getList(p, at.key);
  if (!at || !list) return p;
  const prev = list[at.index - 1];
  const slot = prev && childLists(prev)[0];
  if (!prev || !slot) return p;
  return moveTo(p, id, `${prev.id}:${slot.branch}`, slot.list.length);
}

/** Takes the block out of the block around it, placing it just after. */
export function outdent(p: Program, id: number): Program {
  const at = locate(p, id);
  if (!at || at.key === 'setup' || at.key === 'loop') return p;
  const owner = locate(p, Number(at.key.split(':')[0]));
  if (!owner) return p;
  return moveTo(p, id, owner.key, owner.index + 1);
}

/** A copy of a block and everything inside it, with new ids. */
export function cloneStmt(s: Stmt): Stmt {
  const copy: Stmt = { ...s, id: nextId() };
  if (copy.kind === 'if') {
    copy.then = copy.then.map(cloneStmt);
    copy.else = copy.else ? copy.else.map(cloneStmt) : null;
  } else if (copy.kind === 'repeat' || copy.kind === 'while' || copy.kind === 'for') {
    copy.body = copy.body.map(cloneStmt);
  }
  return copy;
}

export function duplicateBlock(p: Program, id: number): { program: Program; id: number | null } {
  const at = locate(p, id);
  if (!at) return { program: p, id: null };
  const copy = cloneStmt(at.stmt);
  const program = insertAt(p, at.key, at.index + 1, copy);
  return { program, id: program === p ? null : copy.id };
}

export function replaceBlock(p: Program, stmt: Stmt): Program {
  const at = locate(p, stmt.id);
  return at ? updateList(p, at.key, (l) => l.map((s) => (s.id === stmt.id ? stmt : s))) : p;
}
