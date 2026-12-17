"""story 5154 — «does every row of the bundle point at something the bundle has?»

A table-by-table check (registry: every foreign key of a carried table lands on a carried table) cannot see ONE row that points at a person who is not in the bundle — a
member that was removed, a user who was erased. This audit reads the rows: it collects the ids the bundle holds, then counts every reference that lands on none of them, by
table and column, with a few example ids. What to do about one is the caller's choice (refuse, or empty the nullable column).

The reference list is the exporter's (`ref_rules.py`): declared foreign keys, people / project columns, typed ids (`entity_id` + `entity_type`), and ids into tables the bundle does
not carry. The last kind cannot be found in a bundle by design (the new server makes those rows again) and is not audited here. The uuid columns no rule covers are listed in every
report (`unchecked_soft_columns`), so what is not checked is visible.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field

from app.services.org_transfer.bundle import BundleReader
from app.services.org_transfer.ref_rules import ENTITY_TABLE, EnforcedKeys, RefRule, ref_rules, unchecked_soft_columns  # noqa: F401  (the importer's report names the unchecked columns)


@dataclass
class Dangling:
    table: str
    column: str
    targets: tuple[str, ...]
    nullable: bool
    count: int = 0
    examples: list[str] = field(default_factory=list)



class RefIndex:
    """the ids a bundle holds, for the tables some rule points at"""

    def __init__(self, reader: BundleReader, enforced: EnforcedKeys | None = None):
        tables = set(reader.tables)
        self.rules = [r for r in ref_rules(enforced) if r.table in tables and (r.type_column is not None or (r.targets and r.carried))]
        wanted = {t for r in self.rules for t in (r.targets or tuple(ENTITY_TABLE.values()))}
        self.ids: dict[str, set[str]] = {t: set() for t in wanted if t in tables}
        for t in self.ids:
            for row in reader.rows(t):
                self.ids[t].add(row["id"])
        self.by_table: dict[str, list[RefRule]] = defaultdict(list)
        for r in self.rules:
            self.by_table[r.table].append(r)

    def dangles(self, rule: RefRule, value: str | None, row: dict | None = None) -> bool:
        if value is None or rule.absent_ok:
            return False  # an `absent_ok` id may name nothing; whether it names ANOTHER organization's row on this server is asked by importer.refs_into_other_organizations
        if rule.type_column is not None:
            target = ENTITY_TABLE.get((row or {}).get(rule.type_column) or "")
            return target is None or value not in self.ids.get(target, ())
        return not any(value in self.ids.get(t, ()) for t in rule.targets)


def audit(reader: BundleReader, index: RefIndex | None = None) -> list[Dangling]:
    index = index or RefIndex(reader)
    found: dict[tuple[str, str], Dangling] = {}
    for table, rules in index.by_table.items():
        for row in reader.rows(table):
            for r in rules:
                v = row.get(r.column)
                if index.dangles(r, v, row):
                    d = found.setdefault((r.table, r.column), Dangling(r.table, r.column, r.targets or ("<typed>",), r.nullable))
                    d.count += 1
                    if len(d.examples) < 3 and v not in d.examples:
                        d.examples.append(v)
    return sorted(found.values(), key=lambda d: (d.table, d.column))
