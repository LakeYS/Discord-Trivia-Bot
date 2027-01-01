import EventEmitter from "events";

import FileDB from "./database/filedb.js";
import OpenTDB from "./database/opentdb.js";
import MergerDB from "./database/wrapper/mergerdb.js";

/**
 * @typedef {object} QuestionCacheOpts Options for {@link QuestionCache}
 * @property {string} name Internal identifier for this cache.
 * @property {any} questionOpts Question parameters to provide to OpenTDB.
 * @property {((questionData: any) => boolean)} [filter] Callback for
 * filtering database questions.
 */

/**
 * A cache for questions from the database.
 * 
 * A single cache is bound to the options that it uses when fetching, e.g. the
 * combination of category and other properties like "true/false only". If you
 * need multiple different combinations of these, you will need one cache
 * for each. (See: {@link QuestionCache.options}.questionOpts)
 */
export default class QuestionCache extends EventEmitter {
  /** @type {OpenTDB | FileDB | MergerDB} */
  database;

  /**
   * The error object, if one occurred during the last fetch or refill.
   * @type {unknown | undefined}
   */
  error;

  name;

  /**
   * @type {QuestionCacheOpts}
   */
  options;

  questions = [];

  /**
   * Create a new {@link QuestionCache}. For eager loading, call refill() after
   * creating it.
   * 
   * TODO: Token handling
   * @param {OpenTDB | FileDB | MergerDB} database The database in
   * use for this cache.
   * @param {typeof this.options} options Configuration for this question cache.
   */
  constructor(database, options) {
    super();

    this.database = database;
    this.name = options.name;
    this.options = options;
  }

  /**
   * Fetch the next question. Automatically refills as needed.
   * @returns {Promise<any>} The question data.
   */
  async getQuestion() {
    if(this.questions.length === 0) {
      if(this.error !== undefined) {
        console.warn(`Question cache "${this.options.name} is empty ` +
          "following an error, response will be delayed while a refill is " +
          "attempted.");
      }

      await this.refill();
    }

    const question = this.questions.pop();

    if(this.questions.length === 0) {
      void this.refill().catch(err => this.emit("error_refill", err));
    }

    this.error = undefined;

    return question;
  }

  async refill() {
    try {
      const questionsRaw = await this.database.fetchQuestions(
        this.options.questionOpts
      );

      if (!Array.isArray(questionsRaw)) {
        throw new Error("Got invalid questions payload from database during" +
          "cache processing."
        );
      }

      if (this.options.filter !== undefined) {
        const {filter} = this.options;

        this.questions = questionsRaw.filter((question) => filter(question));
      } else {
        this.questions = questionsRaw;
      }

      this.error = undefined;
    } catch(err) {
      this.error = err;
      throw err;
    }
  }
}
