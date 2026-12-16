"""story 5154 — in which order the carried tables go into a server, and which columns wait.

Foreign keys decide the order (a parent table before the tables that point at it). A few links run in a circle (a document's parent is a document · an artifact's version
points at a comment that points at a node that points at a version · a loop run's chosen artifact is an artifact of that loop): for those the NULLABLE columns that close
a circle are left empty when the row goes in and filled in once every table is in (`deferred`). A circle that no nullable column can break is an error here, at plan time,
not a foreign-key violation half-way through an import.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass

import app.models  # noqa: F401  (puts every table on Base.metadata — a command-line run has not imported them yet)
from app.core.database import Base
from app.services.org_transfer.registry import EXCLUDE, TABLES, exportable_columns  # noqa: F401  (re-exported: the importer reads the same column list the exporter wrote)


class PlanError(RuntimeError):
    pass


@dataclass(frozen=True)
class ImportPlan:
    order: tuple[str, ...]
    deferred: dict[str, tuple[str, ...]]


def build_plan(extra_edges: tuple[tuple[str, str, str, bool], ...] = ()) -> ImportPlan:
    """`extra_edges`: (child, parent, column, nullable) links the TARGET database has that the models do not declare (a foreign key a migration added) — the order must follow what the database enforces."""
    carried = sorted(n for n, s in TABLES.items() if s.kind != EXCLUDE)
    edges: list[tuple[str, str, str, bool]] = []  # (child, parent, column, nullable)
    for n in carried:
        for fk in Base.metadata.tables[n].foreign_keys:
            parent = fk.column.table.name
            if parent in TABLES and TABLES[parent].kind != EXCLUDE:
                edges.append((n, parent, fk.parent.name, bool(fk.parent.nullable)))
    seen = {(c, p, col) for c, p, col, _ in edges}
    for c, p, col, nullable in extra_edges:
        if c in carried and p in carried and (c, p, col) not in seen:
            edges.append((c, p, col, nullable))
            seen.add((c, p, col))
    graph: dict[str, set[str]] = defaultdict(set)
    for child, parent, _, _ in edges:
        graph[child].add(parent)

    # strongly connected components (Tarjan, iterative enough for ~130 nodes)
    index: dict[str, int] = {}
    low: dict[str, int] = {}
    stack: list[str] = []
    on: set[str] = set()
    comp_of: dict[str, int] = {}
    comps: list[list[str]] = []
    counter = [0]

    def visit(v: str) -> None:
        index[v] = low[v] = counter[0]
        counter[0] += 1
        stack.append(v)
        on.add(v)
        for w in sorted(graph[v]):
            if w not in index:
                visit(w)
                low[v] = min(low[v], low[w])
            elif w in on:
                low[v] = min(low[v], index[w])
        if low[v] == index[v]:
            comp: list[str] = []
            while True:
                w = stack.pop()
                on.discard(w)
                comp_of[w] = len(comps)
                comp.append(w)
                if w == v:
                    break
            comps.append(comp)

    for v in carried:
        if v not in index:
            visit(v)

    deferred: dict[str, list[str]] = defaultdict(list)
    kept: dict[str, set[str]] = defaultdict(set)  # child -> parents that still must come first
    for child, parent, col, nullable in edges:
        in_circle = child == parent or (comp_of[child] == comp_of[parent])
        if in_circle:
            if not nullable:
                if child == parent or len(comps[comp_of[child]]) > 1:
                    # a NOT NULL link inside a circle cannot be deferred: it must be acyclic among the NOT NULL ones — checked by the sort below
                    kept[child].add(parent)
                continue
            deferred[child].append(col)
        else:
            kept[child].add(parent)

    remaining = {n: set(kept[n]) - {n} for n in carried}
    order: list[str] = []
    ready = sorted(n for n, deps in remaining.items() if not deps)
    while ready:
        n = ready.pop(0)
        order.append(n)
        for m, deps in remaining.items():
            if n in deps:
                deps.discard(n)
                if not deps and m not in order and m not in ready:
                    ready.append(m)
                    ready.sort()
    if len(order) != len(carried):
        stuck = sorted(set(carried) - set(order))
        raise PlanError(f"tables in a circle of NOT NULL links, no column can be deferred: {stuck}")
    return ImportPlan(order=tuple(order), deferred={t: tuple(sorted(c)) for t, c in deferred.items()})
