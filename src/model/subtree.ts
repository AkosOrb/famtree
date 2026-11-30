import { childrenOf, parentsOf, partnersOf, siblingsOf, type TreeIndex } from './graph';
import type { FamilyTree, Id, Story, Union } from './types';

export interface FocusView {
  tree: FamilyTree;
  /** Persons shown whose parents, partners or children are partly hidden. */
  truncated: Set<Id>;
}

/**
 * Which part of the tree a focused view shows around its root person:
 * - around: ancestors, descendants, partners and the root's siblings,
 * - ancestors: only the direct line upwards (pedigree),
 * - descendants: children, grandchildren… with their partners,
 * - hourglass: ancestors and descendants, without siblings.
 */
export type LineageMode = 'around' | 'ancestors' | 'descendants' | 'hourglass';

/** Ancestors of `rootId` up to `generations` levels (Infinity for all), deduplicated. */
function collectAncestors(tree: FamilyTree, index: TreeIndex, rootId: Id, generations: number, into: Set<Id>) {
  let level = [rootId];
  for (let g = 0; g < generations && level.length; g++) {
    level = level.flatMap((id) => parentsOf(tree, index, id)).filter((id) => !into.has(id));
    level.forEach((id) => into.add(id));
  }
}

/** Descendants up to `generations` levels, plus the partners of everyone on the way. */
function collectDescendants(tree: FamilyTree, index: TreeIndex, rootId: Id, generations: number, into: Set<Id>) {
  let level = [rootId];
  for (let g = 0; level.length; g++) {
    level.forEach((id) => partnersOf(tree, index, id).forEach((p) => into.add(p)));
    if (g >= generations) break;
    level = level.flatMap((id) => childrenOf(tree, index, id)).filter((id) => !into.has(id));
    level.forEach((id) => into.add(id));
  }
}

/**
 * The part of the tree around one person: ancestors up to `up` generations,
 * descendants down to `down` generations, plus partners and the person's
 * siblings. Keeps huge trees readable and makes layout cost independent of
 * total size.
 */
export function focusSubtree(tree: FamilyTree, index: TreeIndex, rootId: Id, up: number, down: number): FocusView {
  const include = new Set<Id>([rootId]);
  siblingsOf(tree, index, rootId).forEach((s) => include.add(s));
  collectAncestors(tree, index, rootId, up, include);
  collectDescendants(tree, index, rootId, down, include);
  return buildView(tree, include, (id) => [
    ...parentsOf(tree, index, id),
    ...partnersOf(tree, index, id),
    ...childrenOf(tree, index, id),
  ]);
}

/**
 * A focused view in one of the lineage modes. In the pure ancestor and
 * descendant views the ⊕ marker only flags relatives hidden in the view's own
 * direction (parents beyond the depth limit, or children beyond it), since
 * everyone else's siblings and in-laws are left out on purpose.
 */
export function lineageSubtree(
  tree: FamilyTree,
  index: TreeIndex,
  rootId: Id,
  mode: LineageMode,
  generations: number,
): FocusView {
  if (mode === 'around') return focusSubtree(tree, index, rootId, generations, generations);
  const include = new Set<Id>([rootId]);
  const ancestors = new Set<Id>();
  if (mode !== 'descendants') collectAncestors(tree, index, rootId, generations, ancestors);
  ancestors.forEach((id) => include.add(id));
  const descendants = new Set<Id>([rootId]);
  if (mode !== 'ancestors') collectDescendants(tree, index, rootId, generations, descendants);
  descendants.forEach((id) => include.add(id));
  return buildView(tree, include, (id) => {
    const up = mode !== 'descendants' && (id === rootId || ancestors.has(id)) ? parentsOf(tree, index, id) : [];
    const down = descendants.has(id) && mode !== 'ancestors' ? childrenOf(tree, index, id) : [];
    return [...up, ...down];
  });
}

function buildView(tree: FamilyTree, include: Set<Id>, relatives: (id: Id) => Id[]): FocusView {
  const persons: FamilyTree['persons'] = {};
  include.forEach((id) => (persons[id] = tree.persons[id]));
  const unions: Record<Id, Union> = {};
  for (const u of Object.values(tree.unions)) {
    const partners = u.partners.filter((p) => include.has(p));
    if (!partners.length) continue;
    const children = u.children.filter((c) => include.has(c));
    if (partners.length === 1 && !children.length) continue;
    unions[u.id] =
      partners.length === u.partners.length && children.length === u.children.length ? u : { ...u, partners, children };
  }

  const truncated = new Set<Id>();
  for (const id of include) if (relatives(id).some((r) => !include.has(r))) truncated.add(id);
  return { tree: { ...tree, persons, unions }, truncated };
}

/** Family names in the tree with how many people bear each, the largest family first. */
export function familyNames(tree: FamilyTree): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const p of Object.values(tree.persons)) {
    const name = p.lastName.trim();
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'hu'));
}

/** One family: everyone who bears the family name, and their partners, who married into the family. */
function familyMembers(tree: FamilyTree, index: TreeIndex, name: string): Set<Id> {
  const members = new Set<Id>();
  for (const p of Object.values(tree.persons)) if (p.lastName.trim() === name) members.add(p.id);
  for (const id of [...members]) partnersOf(tree, index, id).forEach((p) => members.add(p));
  return members;
}

/**
 * One or more families together (see familyMembers). Relatives outside them (the
 * in-laws' parents, the children of daughters who took another name) are hidden
 * and flagged. `common` holds the people who belong to more than one of the
 * families, such as a daughter of one family married into the other: the
 * families meet at them. `sides` gives everyone the place of their own family
 * from left to right (0, 1, …), so the layout can keep each family on its own
 * side of the couples that join them.
 */
export function familySubtree(
  tree: FamilyTree,
  index: TreeIndex,
  names: string[],
): FocusView & { common: Set<Id>; sides: Map<Id, number> } {
  const chosen = [...new Set(names)];
  const include = new Set<Id>();
  const seen = new Map<Id, number>();
  for (const name of chosen) {
    for (const id of familyMembers(tree, index, name)) {
      include.add(id);
      seen.set(id, (seen.get(id) ?? 0) + 1);
    }
  }
  const common = new Set([...seen].filter(([, n]) => n > 1).map(([id]) => id));
  const view = buildView(tree, include, (id) => [
    ...parentsOf(tree, index, id),
    ...partnersOf(tree, index, id),
    ...childrenOf(tree, index, id),
  ]);
  return { ...view, common, sides: familySides(tree, index, include, chosen) };
}

/**
 * Each shown person's family (their own name, or for someone who married in,
 * their partner's), and the families' order from left to right: families joined
 * by a couple stand next to each other, with the wife's family on the left
 * where the couples allow it.
 */
function familySides(tree: FamilyTree, index: TreeIndex, include: Set<Id>, names: string[]): Map<Id, number> {
  const family = new Map<Id, number>();
  for (const id of include) {
    const own = names.indexOf(tree.persons[id].lastName.trim());
    if (own >= 0) family.set(id, own);
  }
  for (const id of include) {
    if (family.has(id)) continue;
    const partner = partnersOf(tree, index, id).find((p) => family.has(p));
    family.set(id, partner === undefined ? 0 : family.get(partner)!);
  }

  // Couples joining two families: [wife's family, husband's family].
  const links: [number, number][] = [];
  for (const u of Object.values(tree.unions)) {
    const ps = u.partners.filter((p) => include.has(p));
    if (ps.length !== 2 || family.get(ps[0]) === family.get(ps[1])) continue;
    const [a, b] = tree.persons[ps[0]].gender === 'male' ? [ps[1], ps[0]] : ps;
    links.push([family.get(a)!, family.get(b)!]);
  }
  const cost = (rank: number[]) =>
    links.reduce((c, [w, h]) => c + 10 * (Math.abs(rank[w] - rank[h]) - 1) + (rank[w] > rank[h] ? 1 : 0), 0);
  let best = names.map((_, i) => i);
  if (links.length && names.length <= 7) {
    let bestCost = cost(best);
    const permute = (rest: number[], prefix: number[]) => {
      if (!rest.length) {
        const rank: number[] = [];
        prefix.forEach((f, i) => (rank[f] = i));
        const c = cost(rank);
        if (c < bestCost) ((bestCost = c), (best = rank));
        return;
      }
      rest.forEach((f, i) => permute([...rest.slice(0, i), ...rest.slice(i + 1)], [...prefix, f]));
    };
    permute(best, []);
  }
  return new Map([...family].map(([id, f]) => [id, best[f]]));
}

/**
 * A narrowed view as a tree of its own, to save on its own: only the people it
 * shows and their unions, and only the stories about them (with the others
 * left out of each story's members).
 */
export function narrowedTree(view: FamilyTree): FamilyTree {
  const { stories, ...rest } = view;
  if (!stories) return rest;
  const kept: Record<Id, Story> = {};
  for (const story of Object.values(stories)) {
    const members = story.members.filter((m) => view.persons[m]);
    if (members.length) kept[story.id] = members.length === story.members.length ? story : { ...story, members };
  }
  return { ...rest, stories: kept };
}
