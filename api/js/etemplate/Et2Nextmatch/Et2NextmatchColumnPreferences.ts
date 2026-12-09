import {Et2DatagridColumn} from "../Et2Datagrid/Et2Datagrid.types";
import {CUSTOMFIELD_PREFIX} from "../Et2Customfields/Et2CustomfieldsBase";

export type Et2NextmatchResolvedColumn = Et2DatagridColumn & {
	customFields?: string[];
};

/**
 * Apply legacy Nextmatch column visibility/order, widths, and customfield child
 * visibility to current Datagrid columns.
 */
export function applyLegacyNextmatchColumnPreferences(
	columns : Et2DatagridColumn[],
	storedVisibility : any,
	storedSizes : any
) : Et2NextmatchResolvedColumn[]
{
	const isLegacyVisibilityCsv = typeof storedVisibility === "string" &&
		!storedVisibility.trim().startsWith("[") &&
		!storedVisibility.trim().startsWith("{");
	const visibleKeys = isLegacyVisibilityCsv
	                    ? storedVisibility.split(",").map((value) => String(value).trim()).filter(Boolean)
	                    : [];
	const mappedVisibleKeys = mapLegacyVisibleKeysToCurrentColumns(visibleKeys, columns);
	const visibleCustomfields = legacyVisibleCustomfieldNames(visibleKeys);

	let nextColumns : Et2NextmatchResolvedColumn[] = [...(columns || [])];
	if(mappedVisibleKeys.length)
	{
		nextColumns = applyLegacySelectionOrder(nextColumns, mappedVisibleKeys) as Et2NextmatchResolvedColumn[];
	}

	const widthMap = normalizeLegacyColumnWidthMap(storedSizes);
	nextColumns = nextColumns.map((column) =>
	{
		const key = String(column.key);
		if(typeof widthMap[key] === "undefined")
		{
			return column;
		}
		return {
			...column,
			width: String(widthMap[key])
		};
	});
	applyLegacyCustomfieldVisibility(nextColumns, visibleCustomfields);
	return nextColumns;
}

/**
 * Apply an app's default column selection (the nextmatch `default_cols` setting) to the template's columns
 *
 * The result is what the list shows as long as the user has no column preference of their own, and what
 * resetting the columns goes back to.  `default_cols` is a comma-separated list of column keys:
 * - starting with "!", the columns it names are hidden, in addition to the ones the template hides
 *   (`<column hidden="true"/>`)
 * - otherwise only the columns it names are shown
 * Keys are matched the way a legacy column preference's are, see mapLegacyVisibleKeysToCurrentColumns().
 * A list naming none of the columns changes nothing, rather than hiding all of them.
 */
export function applyDefaultColumns(columns : Et2DatagridColumn[], defaultCols : any) : Et2DatagridColumn[]
{
	if(typeof defaultCols !== "string" || !defaultCols.trim())
	{
		return columns;
	}
	const negated = defaultCols.trim().startsWith("!");
	const keys = defaultCols.trim().substring(negated ? 1 : 0).split(",")
		.map((key) => key.trim()).filter(Boolean);
	const named = new Set(mapLegacyVisibleKeysToCurrentColumns(keys, columns));
	if(!named.size)
	{
		return columns;
	}
	return (columns || []).map((column) =>
	{
		const hidden = negated ? !!column.hidden || named.has(String(column.key)) : !named.has(String(column.key));
		return hidden === !!column.hidden ? column : {...column, hidden};
	});
}

/**
 * Convert resolved columns into Datagrid's structured preference shape.
 *
 * Only a width the user's legacy size preference holds is kept.  Every other column's width is the
 * template's default of the day, and storing that would make it override the template for good, so
 * a later change of a column's width in the template, or a column added or removed before it, would
 * never reach this user.
 *
 * @param storedSizes the legacy `nextmatch-<row_ID>-size` preference, as read
 */
export function datagridColumnPreferenceValue(columns : Et2NextmatchResolvedColumn[], storedSizes? : any) : Array<{
	key : string;
	width?: string;
	hidden : boolean;
	customFields?: string[];
}>
{
	const widthMap = normalizeLegacyColumnWidthMap(storedSizes);
	return (columns || []).map((column) => ({
		key: String(column.key),
		width: typeof column.width === "string" && typeof widthMap[String(column.key)] !== "undefined" ? column.width : undefined,
		hidden: !!column.hidden,
		customFields: column.customFields?.length ? column.customFields : undefined
	}));
}

/**
 * The custom fields a column shows, as the `#name` entries a column list holds them as
 *
 * Only the custom fields column has any.  Without them a saved column list can not tell the custom fields
 * that were shown from all of them.
 */
export function visibleCustomfieldKeys(column : Et2DatagridColumn) : string[]
{
	const header = column.header as any;
	if(String(column.key) !== "customfields" || typeof header?.getCustomfieldVisibility !== "function")
	{
		return [];
	}
	const visibility = header.getCustomfieldVisibility();
	if(!visibility || typeof visibility !== "object")
	{
		return [];
	}
	return Object.keys(visibility).filter((name) => visibility[name] === true).map((name) => CUSTOMFIELD_PREFIX + name);
}

/**
 * Rebuild the legacy Nextmatch CSV-format column-visibility preference (visible
 * column keys, in order, with `#`-prefixed custom-field markers) from current
 * Datagrid columns.
 *
 * Some apps' PHP still reads this format directly under the `nextmatch-<rowTemplateId>`
 * preference key, independent of whatever key Datagrid's own structured
 * `{key, hidden, width, customFields}` preference is stored under. This lives here,
 * not in `Et2Datagrid`, so the generic datagrid never needs to know legacy Nextmatch
 * CSV shapes exist - see `Et2Nextmatch._persistLegacyColumnSelection()`.
 */
export function legacyColumnSelectionCsv(columns : Et2DatagridColumn[]) : string
{
	return (columns || [])
		.filter((column) => !column.hidden)
		.map((column) =>
		{
			const key = String(column.key);
			const header = column.header as any;
			if(typeof header?.getCustomfieldVisibility !== "function")
			{
				return key;
			}
			const visibility = header.getCustomfieldVisibility();
			if(!visibility || typeof visibility !== "object")
			{
				return key;
			}
			const visibleFields = Object.keys(visibility).filter((name) => visibility[name] === true);
			return [key, ...visibleFields.map((name) => CUSTOMFIELD_PREFIX + name)].join(",");
		})
		.join(",");
}

/**
 * Apply selected-order visibility semantics used by legacy Nextmatch CSV preferences.
 */
export function applyLegacySelectionOrder(columns : Et2DatagridColumn[], selectedKeysInOrder : string[]) : Et2DatagridColumn[]
{
	const selectedKeys = new Set(selectedKeysInOrder);
	const byKey = new Map((columns || []).map((column) => [String(column.key), column]));
	const selectedOrdered = selectedKeysInOrder
		.map((key) => byKey.get(String(key)))
		.filter(Boolean) as Et2DatagridColumn[];
	let selectedCursor = 0;
	return (columns || []).map((column) =>
	{
		const key = String(column.key);
		if(selectedKeys.has(key) && selectedCursor < selectedOrdered.length)
		{
			const ordered = selectedOrdered[selectedCursor++];
			return {
				...ordered,
				hidden: false
			};
		}
		return {
			...column,
			hidden: true
		};
	});
}

/**
 * Map legacy Nextmatch visibility keys onto current datagrid column keys.
 *
 * Older preferences can contain expanded/duplicated composite keys or historic
 * custom-field markers (eg `#text`) that no longer match current column keys.
 */
export function mapLegacyVisibleKeysToCurrentColumns(legacyKeys : string[], columns : Et2DatagridColumn[]) : string[]
{
	const currentKeys = (columns || []).map((column) => String(column.key || "")).filter(Boolean);
	if(!legacyKeys.length || !currentKeys.length)
	{
		return [];
	}
	const currentKeySet = new Set(currentKeys);
	const used = new Set<string>();
	const mapped : string[] = [];
	const currentNormalized = new Map<string, string[]>();
	for(const key of currentKeys)
	{
		currentNormalized.set(key, normalizeLegacyColumnKeyTokens(key));
	}

	for(const legacyKeyRaw of legacyKeys)
	{
		const legacyKey = String(legacyKeyRaw || "").trim();
		if(!legacyKey)
		{
			continue;
		}
		// Exact key match first.
		if(currentKeySet.has(legacyKey) && !used.has(legacyKey))
		{
			mapped.push(legacyKey);
			used.add(legacyKey);
			continue;
		}
		// Historic custom-field placeholders map to `customfields` when available.
		if(legacyKey.startsWith("#") && currentKeySet.has("customfields") && !used.has("customfields"))
		{
			mapped.push("customfields");
			used.add("customfields");
			continue;
		}

		const legacyTokens = normalizeLegacyColumnKeyTokens(legacyKey);
		if(!legacyTokens.length)
		{
			continue;
		}
		let bestKey : string | null = null;
		let bestScore = 0;
		for(const currentKey of currentKeys)
		{
			if(used.has(currentKey))
			{
				continue;
			}
			const currentTokens = currentNormalized.get(currentKey) || [];
			const score = legacyColumnKeySimilarityScore(legacyTokens, currentTokens);
			if(score > bestScore)
			{
				bestScore = score;
				bestKey = currentKey;
			}
		}
		// Threshold tuned to prefer clearly-related composites only.
		if(bestKey && bestScore >= 0.6)
		{
			mapped.push(bestKey);
			used.add(bestKey);
		}
	}
	return mapped;
}

/**
 * Extract selected customfield names from legacy visibility CSV entries.
 */
export function legacyVisibleCustomfieldNames(legacyKeys : string[]) : string[]
{
	const names : string[] = [];
	const seen = new Set<string>();
	for(const key of legacyKeys || [])
	{
		const value = String(key || "").trim();
		if(!value.startsWith("#") || value.length <= 1)
		{
			continue;
		}
		const name = value.slice(1);
		if(seen.has(name))
		{
			continue;
		}
		names.push(name);
		seen.add(name);
	}
	return names;
}

/**
 * Apply selected legacy customfield entries to the customfields column header.
 */
export function applyLegacyCustomfieldVisibility(
	columns : Et2NextmatchResolvedColumn[],
	visibleCustomfields : string[]
) : boolean
{
	if(!visibleCustomfields.length)
	{
		return false;
	}
	const visibility = visibleCustomfields.reduce((result, fieldName) =>
	{
		result[fieldName] = true;
		return result;
	}, {} as Record<string, boolean>);
	for(const column of columns || [])
	{
		if(String(column.key) !== "customfields")
		{
			continue;
		}
		column.customFields = Object.keys(visibility).filter((name) => visibility[name] === true);
		const header = column.header as any;
		if(!header)
		{
			return true;
		}
		if(typeof header.setCustomfieldVisibility === "function")
		{
			header.setCustomfieldVisibility(visibility);
		}
		else
		{
			header.fields = {...visibility};
			header.requestUpdate?.("fields");
		}
		return true;
	}
	return false;
}

/**
 * Show every custom field in the customfields column
 *
 * What a column list that shows the customfields column without naming any custom field means: not a
 * selection of them, so the ones shown before are not kept.
 */
export function showAllCustomfields(columns : Et2NextmatchResolvedColumn[]) : void
{
	for(const column of columns || [])
	{
		const header = column.header as any;
		if(String(column.key) !== "customfields" || typeof header?.setCustomfieldVisibility !== "function")
		{
			continue;
		}
		const visibility = Object.keys(header.getCustomfieldVisibility() || {}).reduce((result, name) =>
		{
			result[name] = true;
			return result;
		}, {} as Record<string, boolean>);
		column.customFields = Object.keys(visibility);
		header.setCustomfieldVisibility(visibility);
	}
}

/**
 * Normalize legacy stored column-size preference into a key/value map.
 */
export function normalizeLegacyColumnWidthMap(storedSizes : any) : Record<string, any>
{
	if(typeof storedSizes === "string")
	{
		try
		{
			return JSON.parse(storedSizes);
		}
		catch(e)
		{
			return {};
		}
	}
	if(storedSizes && typeof storedSizes === "object")
	{
		return storedSizes;
	}
	return {};
}

/**
 * Tokenize and normalize legacy/current column keys for fuzzy matching.
 */
export function normalizeLegacyColumnKeyTokens(key : string) : string[]
{
	const tokens = String(key || "")
		.toLowerCase()
		.replace(/^#+/, "")
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
	// Dedupe repeated runs and global repeats while preserving order.
	const normalized : string[] = [];
	for(const token of tokens)
	{
		if(normalized[normalized.length - 1] === token)
		{
			continue;
		}
		if(normalized.includes(token))
		{
			continue;
		}
		normalized.push(token);
	}
	return normalized;
}

/**
 * Similarity score for legacy/current key token lists.
 */
export function legacyColumnKeySimilarityScore(legacyTokens : string[], currentTokens : string[]) : number
{
	if(!legacyTokens.length || !currentTokens.length)
	{
		return 0;
	}
	const currentSet = new Set(currentTokens);
	let overlap = 0;
	for(const token of legacyTokens)
	{
		if(currentSet.has(token))
		{
			overlap++;
		}
	}
	const overlapRatio = overlap / Math.max(legacyTokens.length, currentTokens.length);
	const legacyContainsCurrent = currentTokens.every((token) => legacyTokens.includes(token)) ? 0.35 : 0;
	const currentContainsLegacy = legacyTokens.every((token) => currentTokens.includes(token)) ? 0.25 : 0;
	return overlapRatio + legacyContainsCurrent + currentContainsLegacy;
}
