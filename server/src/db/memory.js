/**
 * In-memory database with the small part of the MongoDB driver API that the
 * server uses. It lets the server run and be tested without MongoDB Atlas:
 * unit tests and `npm run dev:local` use it, production uses the real
 * driver (db/mongo.js) through the same calls.
 *
 * Supported: `collection(name)` with findOne, find (sort, limit), insertOne,
 * insertMany, updateOne, updateMany, deleteOne, deleteMany, countDocuments
 * and createIndex (unique indexes are enforced). Filters support equality
 * on (dotted) fields, `$in`, `$nin`, `$ne`, `$exists`, `$gt`, `$gte`,
 * `$lt`, `$lte`, `$or` and `$and`; updates support `$set`, `$unset`,
 * `$inc`, `$push`, `$pull`, `$addToSet` and `$setOnInsert`. Anything else
 * throws, so a query that only works in Atlas is caught by the tests.
 * @module server/db/memory
 */

// Types ----------------------------------------------------------------------

/** @typedef {Record<string, any>} Doc */

/**
 * Result of an update, as the MongoDB driver reports it.
 * @typedef {object} UpdateResult
 * @property {number} matchedCount - Documents that matched the filter.
 * @property {number} upsertedCount - Documents an upsert inserted.
 * @property {number} modifiedCount - Documents that were changed.
 * @property {string | null} upsertedId - Id of an inserted document.
 */

// Values ---------------------------------------------------------------------

/**
 * Copy a value deeply, keeping dates as dates, so callers never share
 * objects with the stored documents (as with a real database).
 * @template T
 * @param {T} value - Value to copy.
 * @returns {T} The copy.
 */
function copy(value) {
  return structuredClone(value);
}

/**
 * Turn a value into something comparable with `<` and `===`.
 * @param {unknown} value - Stored or filter value.
 * @returns {unknown} Dates as numbers, other values unchanged.
 */
function comparable(value) {
  return value instanceof Date ? value.getTime() : value;
}

/**
 * Check two values for equality the way MongoDB does for simple values.
 * @param {unknown} first - First value.
 * @param {unknown} second - Second value.
 * @returns {boolean} True when equal.
 */
function equals(first, second) {
  if (typeof first === "object" && first !== null && !(first instanceof Date)) {
    return JSON.stringify(first) === JSON.stringify(second);
  }
  return comparable(first) === comparable(second);
}

/**
 * Read a dotted path ("items.milk.updatedAt") from a document.
 * @param {Doc} doc - Document.
 * @param {string} path - Dotted path.
 * @returns {unknown} The value, or undefined.
 */
function getPath(doc, path) {
  /** @type {any} */
  let value = doc;
  for (const key of path.split(".")) {
    if (value === null || typeof value !== "object") {
      return undefined;
    }
    value = value[key];
  }
  return value;
}

/**
 * Write a dotted path in a document, creating objects on the way.
 * @param {Doc} doc - Document (changed in place: it is a private copy).
 * @param {string} path - Dotted path.
 * @param {unknown} value - Value to write.
 * @returns {void}
 */
function setPath(doc, path, value) {
  const keys = path.split(".");
  /** @type {any} */
  let target = doc;
  for (const key of keys.slice(0, -1)) {
    if (target[key] === null || typeof target[key] !== "object") {
      target[key] = {};
    }
    target = target[key];
  }
  target[keys[keys.length - 1]] = value;
}

/**
 * Remove a dotted path from a document.
 * @param {Doc} doc - Document (changed in place).
 * @param {string} path - Dotted path.
 * @returns {void}
 */
function unsetPath(doc, path) {
  const keys = path.split(".");
  const parent = getPath(doc, keys.slice(0, -1).join("."));
  const target = keys.length === 1 ? doc : parent;
  if (target !== null && typeof target === "object") {
    delete (/** @type {any} */ (target))[keys[keys.length - 1]];
  }
}

// Filters --------------------------------------------------------------------

/**
 * Check one field value against a filter condition.
 * @param {unknown} value - Field value (undefined when missing).
 * @param {unknown} condition - Plain value or operator object.
 * @returns {boolean} True when it matches.
 */
function matchesCondition(value, condition) {
  const isOperatorObject =
    typeof condition === "object" &&
    condition !== null &&
    !(condition instanceof Date) &&
    !Array.isArray(condition) &&
    Object.keys(condition).some((key) => key.startsWith("$"));
  if (!isOperatorObject) {
    // Like MongoDB, a plain value also matches an array that contains it.
    return Array.isArray(value) && !Array.isArray(condition)
      ? value.some((element) => equals(element, condition))
      : equals(value ?? null, condition);
  }
  return Object.entries(/** @type {Doc} */ (condition)).every(([operator, operand]) => {
    const left = comparable(value);
    const right = comparable(operand);
    switch (operator) {
      case "$in":
        return operand.some((/** @type {unknown} */ option) => matchesCondition(value, option));
      case "$nin":
        return !operand.some((/** @type {unknown} */ option) => matchesCondition(value, option));
      case "$ne":
        return !matchesCondition(value, operand);
      case "$exists":
        return (value !== undefined) === Boolean(operand);
      case "$gt":
        return value !== undefined && value !== null && left > right;
      case "$gte":
        return value !== undefined && value !== null && left >= right;
      case "$lt":
        return value !== undefined && value !== null && left < right;
      case "$lte":
        return value !== undefined && value !== null && left <= right;
      default:
        throw new Error(`memory db: unsupported filter operator ${operator}`);
    }
  });
}

/**
 * Check a document against a MongoDB-style filter.
 * @param {Doc} doc - Document.
 * @param {Doc} filter - Filter.
 * @returns {boolean} True when it matches.
 */
export function matches(doc, filter) {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === "$or") {
      return condition.some((/** @type {Doc} */ part) => matches(doc, part));
    }
    if (key === "$and") {
      return condition.every((/** @type {Doc} */ part) => matches(doc, part));
    }
    if (key.startsWith("$")) {
      throw new Error(`memory db: unsupported filter operator ${key}`);
    }
    return matchesCondition(getPath(doc, key), condition);
  });
}

// Updates --------------------------------------------------------------------

/**
 * Apply a MongoDB-style update to a private copy of a document.
 * @param {Doc} doc - Document copy (changed in place).
 * @param {Doc} update - Update with operators.
 * @param {boolean} isInsert - The document is being inserted (upsert).
 * @returns {void}
 */
function applyUpdate(doc, update, isInsert) {
  for (const [operator, fields] of Object.entries(update)) {
    for (const [path, value] of Object.entries(fields)) {
      switch (operator) {
        case "$set":
          setPath(doc, path, copy(value));
          break;
        case "$setOnInsert":
          if (isInsert) {
            setPath(doc, path, copy(value));
          }
          break;
        case "$unset":
          unsetPath(doc, path);
          break;
        case "$inc":
          setPath(doc, path, (Number(getPath(doc, path)) || 0) + value);
          break;
        case "$push":
          setPath(doc, path, [...(/** @type {unknown[]} */ (getPath(doc, path)) ?? []), copy(value)]);
          break;
        case "$addToSet": {
          const current = /** @type {unknown[]} */ (getPath(doc, path)) ?? [];
          if (!current.some((element) => equals(element, value))) {
            setPath(doc, path, [...current, copy(value)]);
          }
          break;
        }
        case "$pull": {
          const current = /** @type {unknown[]} */ (getPath(doc, path)) ?? [];
          setPath(doc, path, current.filter((element) => !matchesCondition(element, value)));
          break;
        }
        default:
          throw new Error(`memory db: unsupported update operator ${operator}`);
      }
    }
  }
}

/**
 * Build the document an upsert inserts: the plain equality fields of the
 * filter, then the update.
 * @param {Doc} filter - Filter of the upsert.
 * @param {Doc} update - Update of the upsert.
 * @returns {Doc} New document.
 */
function upsertDocument(filter, update) {
  /** @type {Doc} */
  const doc = {};
  for (const [key, value] of Object.entries(filter)) {
    const isPlain = !key.startsWith("$") &&
      !(typeof value === "object" && value !== null && !(value instanceof Date) &&
        Object.keys(value).some((inner) => inner.startsWith("$")));
    if (isPlain) {
      setPath(doc, key, copy(value));
    }
  }
  applyUpdate(doc, update, true);
  return doc;
}

// Collection -----------------------------------------------------------------

/** Error code MongoDB uses for a unique index violation. */
export const DUPLICATE_KEY = 11000;

/**
 * One collection: an array of documents plus its unique indexes.
 */
class MemoryCollection {
  constructor() {
    /** @type {Doc[]} */
    this.docs = [];
    /** @type {string[][]} Field lists of the unique indexes. */
    this.uniqueIndexes = [["_id"]];
  }

  /**
   * Throw MongoDB's duplicate key error if `doc` clashes with another one.
   * @param {Doc} doc - Document about to be stored.
   * @param {Doc | null} replacing - The stored document it replaces.
   * @returns {void}
   */
  checkUnique(doc, replacing) {
    for (const fields of this.uniqueIndexes) {
      const key = JSON.stringify(fields.map((field) => comparable(getPath(doc, field))));
      const clash = this.docs.some(
        (other) =>
          other !== replacing &&
          JSON.stringify(fields.map((field) => comparable(getPath(other, field)))) === key,
      );
      if (clash) {
        throw Object.assign(new Error(`E11000 duplicate key: ${fields.join(", ")}`), {
          code: DUPLICATE_KEY,
        });
      }
    }
  }

  /**
   * @param {Doc} keys - Index keys, e.g. `{ householdId: 1, productId: 1 }`.
   * @param {{ unique?: boolean }} [options] - Index options.
   * @returns {Promise<string>} Index name.
   */
  async createIndex(keys, options = {}) {
    const fields = Object.keys(keys);
    if (options.unique) {
      this.uniqueIndexes.push(fields);
    }
    return fields.join("_");
  }

  /**
   * @param {Doc} [filter] - Filter.
   * @returns {Promise<Doc | null>} A copy of the first match.
   */
  async findOne(filter = {}) {
    const doc = this.docs.find((candidate) => matches(candidate, filter));
    return doc ? copy(doc) : null;
  }

  /**
   * @param {Doc} [filter] - Filter.
   * @param {{ sort?: Record<string, 1 | -1>, limit?: number }} [options] -
   *   Sort and limit.
   * @returns {{ toArray: () => Promise<Doc[]> }} A cursor-like object.
   */
  find(filter = {}, options = {}) {
    return {
      toArray: async () => {
        let result = this.docs.filter((doc) => matches(doc, filter));
        if (options.sort) {
          const sortFields = Object.entries(options.sort);
          result = [...result].sort((first, second) => {
            for (const [field, direction] of sortFields) {
              const left = /** @type {any} */ (comparable(getPath(first, field)));
              const right = /** @type {any} */ (comparable(getPath(second, field)));
              if (left < right) return -direction;
              if (left > right) return direction;
            }
            return 0;
          });
        }
        if (options.limit) {
          result = result.slice(0, options.limit);
        }
        return result.map(copy);
      },
    };
  }

  /**
   * @param {Doc} [filter] - Filter.
   * @returns {Promise<number>} Number of matches.
   */
  async countDocuments(filter = {}) {
    return this.docs.filter((doc) => matches(doc, filter)).length;
  }

  /**
   * @param {Doc} doc - Document; must have an `_id`.
   * @returns {Promise<{ insertedId: unknown }>} Insert result.
   */
  async insertOne(doc) {
    if (doc._id === undefined) {
      throw new Error("memory db: documents need an _id");
    }
    const stored = copy(doc);
    this.checkUnique(stored, null);
    this.docs.push(stored);
    return { insertedId: stored._id };
  }

  /**
   * @param {Doc[]} docs - Documents.
   * @returns {Promise<{ insertedCount: number }>} Insert result.
   */
  async insertMany(docs) {
    for (const doc of docs) {
      await this.insertOne(doc);
    }
    return { insertedCount: docs.length };
  }

  /**
   * @param {Doc} filter - Filter.
   * @param {Doc} update - Update operators.
   * @param {{ upsert?: boolean }} [options] - Upsert or not.
   * @returns {Promise<UpdateResult>} Update result.
   */
  async updateOne(filter, update, options = {}) {
    const index = this.docs.findIndex((doc) => matches(doc, filter));
    if (index === -1) {
      if (!options.upsert) {
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0, upsertedId: null };
      }
      const doc = upsertDocument(filter, update);
      if (doc._id === undefined) {
        doc._id = crypto.randomUUID();
      }
      this.checkUnique(doc, null);
      this.docs.push(doc);
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: doc._id };
    }
    const current = this.docs[index];
    const updated = copy(current);
    applyUpdate(updated, update, false);
    this.checkUnique(updated, current);
    const modified = JSON.stringify(updated) !== JSON.stringify(current);
    this.docs[index] = updated;
    return { matchedCount: 1, modifiedCount: modified ? 1 : 0, upsertedCount: 0, upsertedId: null };
  }

  /**
   * @param {Doc} filter - Filter.
   * @param {Doc} update - Update operators.
   * @returns {Promise<UpdateResult>} Update result.
   */
  async updateMany(filter, update) {
    let matchedCount = 0;
    let modifiedCount = 0;
    for (const [index, current] of this.docs.entries()) {
      if (!matches(current, filter)) {
        continue;
      }
      matchedCount += 1;
      const updated = copy(current);
      applyUpdate(updated, update, false);
      this.checkUnique(updated, current);
      if (JSON.stringify(updated) !== JSON.stringify(current)) {
        modifiedCount += 1;
      }
      this.docs[index] = updated;
    }
    return { matchedCount, modifiedCount, upsertedCount: 0, upsertedId: null };
  }

  /**
   * @param {Doc} filter - Filter.
   * @returns {Promise<{ deletedCount: number }>} Delete result.
   */
  async deleteOne(filter) {
    const index = this.docs.findIndex((doc) => matches(doc, filter));
    if (index === -1) {
      return { deletedCount: 0 };
    }
    this.docs.splice(index, 1);
    return { deletedCount: 1 };
  }

  /**
   * @param {Doc} filter - Filter.
   * @returns {Promise<{ deletedCount: number }>} Delete result.
   */
  async deleteMany(filter) {
    const before = this.docs.length;
    this.docs = this.docs.filter((doc) => !matches(doc, filter));
    return { deletedCount: before - this.docs.length };
  }
}

// Database -------------------------------------------------------------------

/**
 * Create an empty in-memory database.
 * @returns {{ collection: (name: string) => MemoryCollection }} Database
 *   with the driver's `collection()` method.
 */
export function createMemoryDb() {
  /** @type {Map<string, MemoryCollection>} */
  const collections = new Map();
  return {
    collection(name) {
      if (!collections.has(name)) {
        collections.set(name, new MemoryCollection());
      }
      return /** @type {MemoryCollection} */ (collections.get(name));
    },
  };
}
