/** 商品、分类、规格、套装与资源（第 7、8 节）。 */

import type { Step } from '../db/executor';
import type {
  Asset,
  BundleComponent,
  Category,
  Product,
  ProductType,
  ProductVariant
} from '../domain/types';
import { newId, nowIso } from '../domain/ids';
import { auditStep, ex } from './context';

export class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DomainError';
  }
}

/* ---------------------------------------------------------------- 分类 */

export function listCategories(includeHidden = true): Promise<Category[]> {
  const sql = includeHidden
    ? 'SELECT * FROM categories ORDER BY sort_order, name'
    : 'SELECT * FROM categories WHERE hidden = 0 ORDER BY sort_order, name';
  return ex().read<Category>(sql);
}

export async function createCategory(name: string): Promise<string> {
  const trimmed = name.trim();
  if (!trimmed) throw new DomainError('分类名称不能为空');
  const dup = await ex().readOne('SELECT id FROM categories WHERE name = ?', [trimmed]);
  if (dup) throw new DomainError('已存在同名分类');
  const id = newId();
  const now = nowIso();
  await ex().tx([
    {
      t: 'run',
      sql: 'INSERT INTO categories (id, name, sort_order, hidden, created_at, updated_at) VALUES (?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM categories), 0, ?, ?)',
      params: [id, trimmed, now, now]
    }
  ]);
  return id;
}

export async function updateCategory(
  id: string,
  patch: { name?: string; sort_order?: number; hidden?: boolean }
): Promise<void> {
  const steps: Step[] = [];
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new DomainError('分类名称不能为空');
    const dup = await ex().readOne('SELECT id FROM categories WHERE name = ? AND id <> ?', [trimmed, id]);
    if (dup) throw new DomainError('已存在同名分类');
    steps.push({ t: 'run', sql: 'UPDATE categories SET name = ?, updated_at = ? WHERE id = ?', params: [trimmed, nowIso(), id] });
  }
  if (patch.sort_order !== undefined) {
    steps.push({ t: 'run', sql: 'UPDATE categories SET sort_order = ?, updated_at = ? WHERE id = ?', params: [patch.sort_order, nowIso(), id] });
  }
  if (patch.hidden !== undefined) {
    steps.push({ t: 'run', sql: 'UPDATE categories SET hidden = ?, updated_at = ? WHERE id = ?', params: [patch.hidden ? 1 : 0, nowIso(), id] });
    steps.push(auditStep('category.hidden', 'category', id, { hidden: patch.hidden }));
  }
  if (steps.length) await ex().tx(steps);
}

export async function deleteCategory(id: string): Promise<void> {
  const used = await ex().readOne<{ c: number }>('SELECT COUNT(*) AS c FROM products WHERE category_id = ?', [id]);
  if (Number(used?.c ?? 0) > 0) {
    throw new DomainError('该分类下仍有商品，请先移动到其他分类');
  }
  await ex().tx([{ t: 'run', sql: 'DELETE FROM categories WHERE id = ?', params: [id], expectChanges: 1 }]);
}

/**
 * 每个分类下的商品数。
 * 口径和服务层 deleteCategory 的拦截保持一致（含已归档）——
 * 两处不一致的话，界面会显示「0 件」却删不掉，摊主只会觉得是 bug。
 */
export function countProductsByCategory(): Promise<{ category_id: string | null; c: number }[]> {
  return ex().read<{ category_id: string | null; c: number }>(
    'SELECT category_id, COUNT(*) AS c FROM products GROUP BY category_id'
  );
}

/* ---------------------------------------------------------------- 商品 */

export interface ProductFilter {
  search?: string;
  categoryId?: string | null;
  archived?: boolean | null;
  type?: ProductType | null;
  eventId?: string | null;
  enabledInEvent?: boolean | null;
}

export interface ProductWithVariants extends Product {
  variants: ProductVariant[];
  category_name: string | null;
}

export async function listProducts(filter: ProductFilter = {}): Promise<ProductWithVariants[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.search) {
    where.push('(p.name LIKE ? OR p.short_name LIKE ? OR p.tags LIKE ? OR EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND (v.name LIKE ? OR v.sku LIKE ?)))');
    const like = `%${filter.search}%`;
    params.push(like, like, like, like, like);
  }
  if (filter.categoryId !== undefined && filter.categoryId !== null) {
    where.push('p.category_id = ?');
    params.push(filter.categoryId);
  }
  if (filter.archived !== undefined && filter.archived !== null) {
    where.push('p.archived = ?');
    params.push(filter.archived ? 1 : 0);
  }
  if (filter.type) {
    where.push('p.type = ?');
    params.push(filter.type);
  }
  if (filter.eventId && filter.enabledInEvent !== undefined && filter.enabledInEvent !== null) {
    if (filter.enabledInEvent) {
      where.push('EXISTS (SELECT 1 FROM event_variant_configs c JOIN product_variants v ON v.id = c.variant_id WHERE c.event_id = ? AND v.product_id = p.id AND c.enabled = 1)');
    } else {
      where.push('NOT EXISTS (SELECT 1 FROM event_variant_configs c JOIN product_variants v ON v.id = c.variant_id WHERE c.event_id = ? AND v.product_id = p.id AND c.enabled = 1)');
    }
    params.push(filter.eventId);
  }
  const sql = `SELECT p.*, c.name AS category_name
    FROM products p LEFT JOIN categories c ON c.id = p.category_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY p.archived, p.name`;
  const products = await ex().read<ProductWithVariants>(sql, params);
  if (!products.length) return products;
  const ids = products.map((p) => p.id);
  const placeholders = ids.map(() => '?').join(',');
  const variants = await ex().read<ProductVariant>(
    `SELECT * FROM product_variants WHERE product_id IN (${placeholders}) ORDER BY sort_order, name`,
    ids
  );
  const byProduct = new Map<string, ProductVariant[]>();
  for (const v of variants) {
    const arr = byProduct.get(v.product_id) ?? [];
    arr.push(v);
    byProduct.set(v.product_id, arr);
  }
  for (const p of products) p.variants = byProduct.get(p.id) ?? [];
  return products;
}

export async function getProduct(id: string): Promise<ProductWithVariants | null> {
  const p = await ex().readOne<ProductWithVariants>(
    'SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?',
    [id]
  );
  if (!p) return null;
  p.variants = await ex().read<ProductVariant>(
    'SELECT * FROM product_variants WHERE product_id = ? ORDER BY sort_order, name',
    [id]
  );
  return p;
}

export interface ProductInput {
  name: string;
  short_name?: string | null;
  description?: string | null;
  category_id?: string | null;
  fandom?: string | null;
  tags?: string | null;
  type: ProductType;
  default_currency?: 'CNY' | 'JPY';
  default_price_minor?: number | null;
  optional_cost_minor?: number | null;
  cover_asset_id?: string | null;
  variantName?: string;
  sku?: string | null;
}

/** 商品资料、规格编号和套装内容随同一次保存一起提交。 */
interface ProductEdits {
  variants?: Array<{ id: string; name: string; sku: string | null }>;
  bundle?: { variantId: string; components: BundleComponentInput[] };
}

async function writeProduct(steps: Step[]) {
  try {
    await ex().tx(steps);
  } catch (e) {
    if (/idx_variants_sku|product_variants\.sku/.test(String(e))) {
      throw new DomainError('这个商品编号已在使用，请换一个或留空');
    }
    throw e;
  }
}

export async function createProduct(input: ProductInput, components?: BundleComponentInput[]): Promise<{ productId: string; variantId: string }> {
  const name = input.name.trim();
  if (!name) throw new DomainError('商品名称不能为空');
  const productId = newId();
  const variantId = newId();
  const now = nowIso();
  const parts = components ? await bundleSteps(variantId, components) : [];
  await writeProduct([
      {
        t: 'run',
        sql: `INSERT INTO products (id, name, short_name, description, category_id, fandom, tags, type,
              default_currency, default_price_minor, optional_cost_minor, cover_asset_id, archived, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        params: [
          productId,
          name,
          input.short_name?.trim() || null,
          input.description ?? null,
          input.category_id ?? null,
          input.fandom?.trim() || null,
          input.tags?.trim() || null,
          input.type,
          input.default_currency ?? 'CNY',
          input.default_price_minor ?? null,
          input.optional_cost_minor ?? null,
          input.cover_asset_id ?? null,
          now,
          now
        ]
      },
      {
        t: 'run',
        sql: 'INSERT INTO product_variants (id, product_id, name, sku, archived, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)',
        params: [variantId, productId, (input.variantName ?? '默认规格').trim() || '默认规格', input.sku?.trim() || null, now, now]
      },
      ...parts
  ]);
  return { productId, variantId };
}

export async function updateProduct(
  id: string,
  patch: Partial<Omit<Product, 'id' | 'created_at' | 'updated_at'>> & { type?: ProductType },
  edits: ProductEdits = {}
): Promise<void> {
  const current = await ex().readOne<Product>('SELECT * FROM products WHERE id = ?', [id]);
  if (!current) throw new DomainError('商品不存在');
  if (patch.type && patch.type !== current.type) {
    const used = await productHasTypeBlockers(id);
    if (used) {
      throw new DomainError(used);
    }
  }
  if (patch.name !== undefined && !patch.name.trim()) {
    throw new DomainError('商品名称不能为空');
  }
  const fields: [string, unknown][] = [];
  const map: Record<string, string> = {
    name: 'name',
    short_name: 'short_name',
    description: 'description',
    category_id: 'category_id',
    fandom: 'fandom',
    tags: 'tags',
    type: 'type',
    default_currency: 'default_currency',
    default_price_minor: 'default_price_minor',
    optional_cost_minor: 'optional_cost_minor',
    cover_asset_id: 'cover_asset_id',
    archived: 'archived'
  };
  for (const [key, col] of Object.entries(map)) {
    const v = (patch as Record<string, unknown>)[key];
    if (v !== undefined) fields.push([col, typeof v === 'string' && key === 'name' ? (v as string).trim() : v]);
  }
  const steps: Step[] = [];
  if (fields.length) steps.push({
    t: 'run',
    sql: `UPDATE products SET ${fields.map(([c]) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
    params: [...fields.map(([, v]) => v as string | number | null), nowIso(), id],
    expectChanges: 1
  });
  const variants = edits.variants ?? [];
  // 多规格的旧商品允许一次交换两个编号，其他商品的编号仍受唯一性约束。
  for (const v of variants) {
    steps.push({ t: 'run', sql: 'UPDATE product_variants SET sku = NULL WHERE id = ? AND product_id = ?', params: [v.id, id], expectChanges: 1 });
  }
  for (const v of variants) {
    steps.push({
      t: 'run', sql: 'UPDATE product_variants SET name = ?, sku = ?, updated_at = ? WHERE id = ? AND product_id = ?',
      params: [v.name.trim() || '默认规格', v.sku?.trim() || null, nowIso(), v.id, id], expectChanges: 1
    });
  }
  if (edits.bundle) {
    steps.push({
      t: 'assert',
      sql: 'SELECT COUNT(*) FROM product_variants WHERE id = ? AND product_id = ?',
      params: [edits.bundle.variantId, id], equals: 1, message: '套装规格有变动，请重新打开商品'
    });
    steps.push(...await bundleSteps(edits.bundle.variantId, edits.bundle.components));
  }
  if (steps.length) await writeProduct(steps);
}

export async function setProductArchived(id: string, archived: boolean): Promise<void> {
  await ex().tx([
    { t: 'run', sql: 'UPDATE products SET archived = ?, updated_at = ? WHERE id = ?', params: [archived ? 1 : 0, nowIso(), id] },
    auditStep(archived ? 'product.archive' : 'product.unarchive', 'product', id, { archived })
  ]);
}

async function productHasTypeBlockers(productId: string): Promise<string | null> {
  const [directOrder, compOrder, invTx, asComponent, asBundle] = await Promise.all([
    ex().readOne<{ c: number }>('SELECT COUNT(*) AS c FROM order_items WHERE product_id = ?', [productId]),
    ex().readOne<{ c: number }>(
      'SELECT COUNT(*) AS c FROM order_inventory_components c JOIN product_variants v ON v.id = c.component_variant_id WHERE v.product_id = ?',
      [productId]
    ),
    ex().readOne<{ c: number }>(
      'SELECT COUNT(*) AS c FROM inventory_transactions t JOIN product_variants v ON v.id = t.variant_id WHERE v.product_id = ?',
      [productId]
    ),
    ex().readOne<{ c: number }>(
      'SELECT COUNT(*) AS c FROM bundle_components bc JOIN product_variants v ON v.id = bc.component_variant_id WHERE v.product_id = ?',
      [productId]
    ),
    ex().readOne<{ c: number }>(
      'SELECT COUNT(*) AS c FROM bundle_components bc JOIN product_variants v ON v.id = bc.bundle_variant_id WHERE v.product_id = ?',
      [productId]
    )
  ]);
  if (Number(directOrder?.c ?? 0) > 0 || Number(compOrder?.c ?? 0) > 0) {
    return '这款商品已有订单。如果要更换库存类型，请另建商品';
  }
  if (Number(invTx?.c ?? 0) > 0) {
    return '这款商品已有库存记录。如果要更换库存类型，请另建商品';
  }
  if (Number(asComponent?.c ?? 0) > 0) {
    return '套装还在使用这款商品，请先从套装中移除，再改库存类型';
  }
  if (Number(asBundle?.c ?? 0) > 0) {
    return '这款套装已经选了单品。如果要更换库存类型，请另建商品';
  }
  return null;
}

/* ---------------------------------------------------------------- 规格 */

export async function createVariant(productId: string, name: string, sku?: string | null): Promise<string> {
  const trimmed = name.trim();
  if (!trimmed) throw new DomainError('规格名称不能为空');
  const id = newId();
  const now = nowIso();
  try {
    await ex().tx([
      {
        t: 'run',
        sql: `INSERT INTO product_variants (id, product_id, name, sku, archived, sort_order, created_at, updated_at)
              VALUES (?, ?, ?, ?, 0, (SELECT COALESCE(MAX(sort_order),0)+1 FROM product_variants WHERE product_id = ?), ?, ?)`,
        params: [id, productId, trimmed, sku?.trim() || null, productId, now, now]
      }
    ]);
  } catch (e) {
    if (String(e).includes('UNIQUE') || String(e).includes('idx_variants_sku')) {
      throw new DomainError('这个商品编号已在使用，请换一个或留空');
    }
    throw e;
  }
  return id;
}

export async function updateVariant(
  id: string,
  patch: { name?: string; sku?: string | null; archived?: boolean; sort_order?: number }
): Promise<void> {
  const steps: Step[] = [];
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new DomainError('规格名称不能为空');
    steps.push({ t: 'run', sql: 'UPDATE product_variants SET name = ?, updated_at = ? WHERE id = ?', params: [trimmed, nowIso(), id] });
  }
  if (patch.sku !== undefined) {
    steps.push({ t: 'run', sql: 'UPDATE product_variants SET sku = ?, updated_at = ? WHERE id = ?', params: [patch.sku?.trim() || null, nowIso(), id] });
  }
  if (patch.archived !== undefined) {
    steps.push({ t: 'run', sql: 'UPDATE product_variants SET archived = ?, updated_at = ? WHERE id = ?', params: [patch.archived ? 1 : 0, nowIso(), id] });
  }
  if (patch.sort_order !== undefined) {
    steps.push({ t: 'run', sql: 'UPDATE product_variants SET sort_order = ?, updated_at = ? WHERE id = ?', params: [patch.sort_order, nowIso(), id] });
  }
  if (!steps.length) return;
  try {
    await ex().tx(steps);
  } catch (e) {
    if (String(e).includes('UNIQUE') || String(e).includes('idx_variants_sku')) {
      throw new DomainError('这个商品编号已在使用，请换一个或留空');
    }
    throw e;
  }
}

/* ---------------------------------------------------------------- 套装 */

export interface BundleComponentInput {
  component_variant_id: string;
  quantity: number;
}

/**
 * 设置套装成分。V1 套装仅包含 normal 类型 Variant，禁止嵌套与自引用。
 */
export async function setBundleComponents(
  bundleVariantId: string,
  components: BundleComponentInput[]
): Promise<void> {
  await ex().tx(await bundleSteps(bundleVariantId, components));
}

async function bundleSteps(bundleVariantId: string, components: BundleComponentInput[]): Promise<Step[]> {
  if (!components.length) throw new DomainError('请至少选一款商品加入套装');
  const seen = new Set<string>();
  for (const c of components) {
    if (!Number.isSafeInteger(c.quantity) || c.quantity <= 0) throw new DomainError('每套的单品数量至少为 1 件，请填整数');
    if (c.component_variant_id === bundleVariantId) throw new DomainError('套装不能包含自己');
    if (seen.has(c.component_variant_id)) throw new DomainError('商品已在套装中，请直接修改件数');
    seen.add(c.component_variant_id);
  }
  const rows = await ex().read<{ id: string; type: ProductType }>(
    `SELECT v.id, p.type FROM product_variants v JOIN products p ON p.id = v.product_id
     WHERE v.id IN (${components.map(() => '?').join(',')})`,
    components.map((c) => c.component_variant_id)
  );
  if (rows.length !== components.length) throw new DomainError('有商品已被删除，请重新选择');
  const bad = rows.filter((r) => r.type !== 'normal');
  if (bad.length) throw new DomainError('套装只能添加「普通库存」商品');

  const steps: Step[] = [
    { t: 'run', sql: 'DELETE FROM bundle_components WHERE bundle_variant_id = ?', params: [bundleVariantId] }
  ];
  for (const c of components) {
    steps.push({
      t: 'run',
      sql: 'INSERT INTO bundle_components (bundle_variant_id, component_variant_id, quantity) VALUES (?, ?, ?)',
      params: [bundleVariantId, c.component_variant_id, c.quantity]
    });
  }
  return steps;
}

export function getBundleComponents(bundleVariantId: string): Promise<BundleComponent[]> {
  return ex().read<BundleComponent>(
    'SELECT * FROM bundle_components WHERE bundle_variant_id = ?',
    [bundleVariantId]
  );
}

/** 取一批套装的成分（一次查询，避免 N+1）。 */
export async function getBundleComponentsBatch(
  bundleVariantIds: string[]
): Promise<Map<string, BundleComponent[]>> {
  const map = new Map<string, BundleComponent[]>();
  if (!bundleVariantIds.length) return map;
  const rows = await ex().read<BundleComponent>(
    `SELECT * FROM bundle_components WHERE bundle_variant_id IN (${bundleVariantIds.map(() => '?').join(',')})`,
    bundleVariantIds
  );
  for (const r of rows) {
    const arr = map.get(r.bundle_variant_id) ?? [];
    arr.push(r);
    map.set(r.bundle_variant_id, arr);
  }
  return map;
}

/* ---------------------------------------------------------------- 资源 */

export async function createAsset(
  mimeType: string,
  width: number | null,
  height: number | null,
  bytes: Uint8Array,
  hash: string
): Promise<string> {
  const id = newId();
  await ex().tx([
    {
      t: 'run',
      sql: 'INSERT INTO assets (id, mime_type, width, height, blob, hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      params: [id, mimeType, width, height, bytes, hash, nowIso()]
    }
  ]);
  return id;
}

export function getAsset(id: string): Promise<{ mime_type: string; blob: Uint8Array } | null> {
  return ex().readOne<{ mime_type: string; blob: Uint8Array }>(
    'SELECT mime_type, blob FROM assets WHERE id = ?',
    [id]
  );
}

export function listAssets(): Promise<Asset[]> {
  return ex().read<Asset>('SELECT id, mime_type, width, height, hash, created_at FROM assets');
}

/** 清理没有业务引用的资源。仍被引用的不能删除。 */
export async function deleteUnusedAssets(): Promise<number> {
  const [deleted] = await ex().tx([
    {
      t: 'run',
      sql: `DELETE FROM assets
            WHERE NOT EXISTS (SELECT 1 FROM products p WHERE p.cover_asset_id = assets.id)
              AND NOT EXISTS (SELECT 1 FROM payment_methods m WHERE m.qr_asset_id = assets.id)
              AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.planned_qr_asset_id = assets.id)`
    }
  ]);
  return Number(deleted ?? 0);
}
