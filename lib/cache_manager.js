import EventEmitter from "events";

import QuestionCache from "./cache.js";
import FileDB from "./database/filedb.js";
import OpenTDB from "./database/opentdb.js";
import MergerDB from "./database/wrapper/mergerdb.js";

/**
 * @typedef {object} QuestionCacheManagerOpts
 * Options for {@link QuestionCacheManager}
 * @property {string} name Internal identifier for this cache manager. Used as
 * a prefix for the caches that will be created.
 * @property {((questionData: any) => boolean) | undefined} [filter]
 * Callback for filtering database questions.
 */

/**
 * A cache manager that can create one or many question caches as needed for 
 * database queries with various parameters.
 */
export default class QuestionCacheManager extends EventEmitter {
  /** @type {Map<string, QuestionCache>} */
  #caches = new Map();

  options;

  /**
   * Create a new {@link QuestionCacheManager}.
   * @param {OpenTDB | FileDB | MergerDB} database The database in
   * use for this cache manager.
   * @param {QuestionCacheManagerOpts} options Configuration for this question
   * cache manager.
   */
  constructor(database, options) {
    super();

    this.database = database;
    this.options = options;
  }

  /**
   * Fetch a question with the specified options.
   * 
   * This is effectively a superset of {@link QuestionCache.getQuestion}.
   * @param {any} opts Question parameters for the database.
   * @returns {Promise<any>} The question data.
   */
  async getQuestion(opts) {
    // Fetch cache, spinning up if nonexist.
    // Return the result of getQuestion.

    const {category, type} = opts;
    const key = JSON.stringify({category, type});
    let cache = this.#caches.get(key);

    if (!cache) {
      const keyCategory = opts.category ?? "any";
      cache = new QuestionCache(this.database, {
        filter: this.options.filter,
        name: `cache_${this.options.name}_${keyCategory}_${this.#caches.size}`,
        questionOpts: opts,
      });
      this.#caches.set(key, cache);
    }

    return await cache.getQuestion();
  }
}
