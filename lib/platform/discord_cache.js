/** @import Database from "../database/database.js" */
/** @import OpenTDB from "../database/opentdb.js" */

import QuestionCacheManager from "../cache_manager.js";

/**
 * Temporary class for handling tokens, caches, and discord channels.
 * Mirrors the token handling aspects of {@link OpenTDB} to preserve the
 * token handling code for now.
 */
export default class QuestionCacheChannelStore {
  /** @type {Record<string, QuestionCacheManager>} */
  cacheMgrs;

  database;

  /**
   * @param {Database} database The database to use.
   */
  constructor(database) {
    this.cacheMgrs = {};
    this.database = database;
  }

  /**
   * Fetch a cache manager by its channel identifier.
   * @param {string} tokenChannelID The identifier for the channel that this
   * cache corresponds to.
   * 
   * This function mirrors {@link OpenTDB.getTokenByIdentifier}
   * @returns {QuestionCacheManager} The cache manager.
   */
  getCacheByIdentifier(tokenChannelID) {
    if(this.cacheMgrs[tokenChannelID] != null) {
      return this.cacheMgrs[tokenChannelID];
    } else {
      return this.cacheMgrs[tokenChannelID] = new QuestionCacheManager(
        this.database, {
          name: `channel_${tokenChannelID}`,
        }
      );
    }
  }

  /**
   * Delete a manager and its caches.
   * @param {string} tokenChannelId The identifier for the channel that this
   * cache corresponds to.
   */
  cleanupByIdentifier(tokenChannelId) {
    delete this.cacheMgrs[tokenChannelId];
  }
}