// Project probe summaries without importing live request or setup code.
export const numeric = (amount) => Number.isFinite(amount) ? amount : null;

export function listLength(rows) {
    return { length: Array.isArray(rows) ? rows.length : null };
}

export function listStarts(rows) {
    return { starts: rows.map(row => row.timeInterval?.start ?? null).sort() };
}

const each = (items, pick) => Array.isArray(items) ? items.map((item) => item === null ? null : pick(item)) : undefined;

export function amountTotals(response) {
    return { totals: each(response?.totals, ({ totalTime, totalBillableTime, entriesCount, amounts, totalAmount }) => ({
        totalTime, totalBillableTime, entriesCount,
        amounts: each(amounts, ({ type, value, amountByCurrency }) => ({
            type, value, amountByCurrency: each(amountByCurrency, ({ currency, amount }) => ({ currency, amount })),
        })),
        totalAmount,
    })) };
}

export function orderKeys(groups) {
    if (!Array.isArray(groups)) return undefined;
    const ranks = (key) => {
        const sorted = groups.map((group) => group?.[key]).sort();
        return groups.map((group) => sorted.indexOf(group?.[key]) + 1);
    };
    const names = ranks("name"), ids = ranks("_id");
    return groups.map((group, index) => ({
        rank: index + 1, nameRank: names[index], idRank: ids[index],
        amount: numeric(group?.amount), duration: numeric(group?.duration),
        ...(Array.isArray(group?.children) && { children: orderKeys(group.children) }),
    }));
}
