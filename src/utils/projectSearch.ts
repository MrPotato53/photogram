/**
 * Home-page project search: a plain, case-insensitive substring match on the
 * name (no fuzzy matching). Names where the term appears nearer the front rank
 * first; ties keep the order they came in, so the chosen sort still applies.
 */
export function searchByName<T extends { name: string }>(items: readonly T[], query: string): T[] {
  const term = query.trim().toLocaleLowerCase();
  if (term === '') return [...items];

  return items
    .map((item, order) => ({ item, order, at: item.name.toLocaleLowerCase().indexOf(term) }))
    .filter((hit) => hit.at !== -1)
    .sort((a, b) => a.at - b.at || a.order - b.order)
    .map((hit) => hit.item);
}
