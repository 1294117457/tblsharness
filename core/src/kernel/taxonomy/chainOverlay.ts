import type { Chain, ChainLayer, ChainNode, CodeUnit, Peripheral } from '../ir/index.js';
import type { Link } from '../ir/link.js';
import type { ChainPatch } from '../store/chainOverrideStore.js';

function linkKey(l: Pick<Link, 'from' | 'to' | 'kind'>): string {
  return `${l.from}-->${l.to}:${l.kind}`;
}

function unitDisplayName(u: CodeUnit): string {
  const parts = u.id.split(':');
  return parts[parts.length - 1] ?? u.id;
}

function toChainLayer(u: CodeUnit | undefined): ChainLayer {
  const layer = u?.role.layer;
  if (layer === 'entry' || layer === 'function' || layer === 'foundation') {
    return layer;
  }
  return 'function';
}

/**
 * 将 `chainOverrides.json` 中的关系补丁（add_edge / mute_edge）叠加到静态 `links` 上。
 * 返回新数组，不篡改传入的原始数组。
 */
export function applyLinkPatches(
  links: Link[],
  units: CodeUnit[],
  patches: ChainPatch[],
): Link[] {
  if (patches.length === 0) return links;

  const muteRules = patches.filter((p) => p.op === 'mute_edge' && p.from && p.to);
  const addRules = patches.filter((p) => p.op === 'add_edge' && p.from && p.to);

  const filtered =
    muteRules.length === 0
      ? [...links]
      : links.filter(
          (l) =>
            !muteRules.some(
              (m) => m.from === l.from && m.to === l.to && (!m.kind || m.kind === l.kind),
            ),
        );

  if (addRules.length === 0) return filtered;

  const unitById = new Map(units.map((u) => [u.id, u]));
  const existingKeys = new Set(filtered.map(linkKey));

  for (const patch of addRules) {
    const from = patch.from!;
    const to = patch.to!;
    const kind = patch.kind ?? 'code';
    const key = linkKey({ from, to, kind });
    if (existingKeys.has(key)) continue;

    const fromUnit = unitById.get(from);
    const toUnit = unitById.get(to);
    filtered.push({
      from,
      to,
      kind,
      via: patch.via ?? 'agent:overlay',
      confidence: patch.confidence ?? 0.95,
      fromStack: fromUnit?.stack,
      toStack: toUnit?.stack,
      fromFile: fromUnit?.file,
      toFile: toUnit?.file,
      note: patch.note ?? patch.reason ?? 'Agent 链路补边',
    });
    existingKeys.add(key);
  }

  return filtered;
}

/**
 * 将 `chainOverrides.json` 中的链路结构补丁（set_chain_role / bind_counterpart）
 * 叠加到 `buildChains()` 产物上。
 */
export function applyChainPatches(
  chains: Chain[],
  units: CodeUnit[],
  patches: ChainPatch[],
): Chain[] {
  const roleRules = patches.filter((p) => p.op === 'set_chain_role' && p.unitId && p.chainRole);
  const bindRules = patches.filter(
    (p) => p.op === 'bind_counterpart' && p.fromChainId && p.toChainId,
  );
  if (roleRules.length === 0 && bindRules.length === 0) return chains;

  const unitById = new Map(units.map((u) => [u.id, u]));
  const nextChains: Chain[] = chains.map((c) => ({
    ...c,
    layers: c.layers.map((n) => ({ ...n, next: [...n.next] })),
    satellites: [...c.satellites],
    counterparts: c.counterparts ? [...c.counterparts] : undefined,
  }));

  for (const rule of roleRules) {
    const targetUnitId = rule.unitId!;
    for (const chain of nextChains) {
      if (rule.chainId && chain.id !== rule.chainId) continue;

      if (rule.chainRole === 'satellite') {
        const idx = chain.layers.findIndex((n) => n.unitId === targetUnitId);
        if (idx === -1) continue;
        const [removed] = chain.layers.splice(idx, 1);
        for (const node of chain.layers) {
          node.next = node.next.filter((id) => id !== targetUnitId);
        }
        if (!chain.satellites.some((s) => s.unitId === targetUnitId)) {
          const sat: Peripheral = {
            unitId: targetUnitId,
            layer: removed.layer,
            kind: 'other',
            via: rule.reason ?? 'agent:set_chain_role',
          };
          chain.satellites.push(sat);
        }
      } else if (rule.chainRole === 'trunk') {
        const satIdx = chain.satellites.findIndex((s) => s.unitId === targetUnitId);
        if (satIdx === -1 && chain.layers.some((n) => n.unitId === targetUnitId)) continue;
        if (satIdx !== -1) {
          chain.satellites.splice(satIdx, 1);
        }
        if (!chain.layers.some((n) => n.unitId === targetUnitId)) {
          const unit = unitById.get(targetUnitId);
          if (unit) {
            const node: ChainNode = {
              unitId: targetUnitId,
              layer: toChainLayer(unit),
              label: unitDisplayName(unit),
              file: unit.file,
              next: [],
            };
            chain.layers.push(node);
          }
        }
      }
    }
  }

  if (bindRules.length > 0) {
    const chainById = new Map(nextChains.map((c) => [c.id, c]));
    for (const rule of bindRules) {
      const a = chainById.get(rule.fromChainId!);
      const b = chainById.get(rule.toChainId!);
      if (!a || !b) continue;
      a.counterparts = a.counterparts ?? [];
      b.counterparts = b.counterparts ?? [];
      if (!a.counterparts.includes(b.id)) a.counterparts.push(b.id);
      if (!b.counterparts.includes(a.id)) b.counterparts.push(a.id);
    }
  }

  return nextChains;
}
