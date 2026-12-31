import { decode } from "html-entities";

import QuestionCacheManager from "../cache_manager.js";

/** @import {Question} from "../types/database.d.ts" */

/**
 * Filter function for facts from the database.
 * @param {Question} question Question data to filer.
 * @returns {boolean} Whether to keep the question.
 */
function filterFacts(question) {
  if(question.correct_answer !== "True") return false;


  // A few of the true/false questions from OpenTDB are formatted as actual
  // questions. Filter these out.
  if(question.question.endsWith("?")) return false;

  return true;
}

export default (config, database, prefixStr) => {
  const questionOpts = {
    type: "boolean",
  };

  const manager = new QuestionCacheManager(database, {
    name: "manager_facts",
    filter: filterFacts,
  });

  return async function (interactionHelper, categoryInput) {
    let questionRaw;

    let filteredCategory;
    if(categoryInput != null && categoryInput !== "FACT") {
      try {
        filteredCategory = await database.getCategoryFromStr(categoryInput);
      } catch(err) {
        await interactionHelper.maybeReply({embed: {
          color: 14164000,
          description: "Failed to retrieve the category list: An internal " +
          "error occurred."
        }});
        console.error(`Failed to retrieve category list for /fact:\n${err}`);
        console.error(err.stack);
        return;
      }

      if(filteredCategory == null) {
        await interactionHelper.maybeReply({embed: {
          color: 14164000,
          description: `Unable to find the category you specified.\nType \`${prefixStr}play\` to play in random categories, or type \`${prefixStr}categories\` to see a list of categories.`
        }});
        return;
      }
    }

    try {
      questionRaw = await manager.getQuestion({
        ...questionOpts,
        // Hardcoded amount of 16-24 (getting true questions is a matter of
        // chance, so we want a few for safety)
        // OpenTDB will reject requests if there aren't enough questions, so
        // the reduced count helps. Some categories with too few questions
        // still won't work, but this is expected.
        amount: filteredCategory ? 16 : 24,
        category: filteredCategory?.id,
      });
    } catch(err) {
      if(err.code === 5) {
        if(config["database-rate-limit-mode"] === true) {
          console.warn("!!! Got rate limit code during /fact!");
          console.trace();
        }

        await interactionHelper.maybeReply({embed: {
          color: 14164000,
          description: "Too many commands have been used at once. Please" +
          " wait a few moments before trying again."
        }});
        return;
      } else if(err.code === 1) {
        // Some categories
        await interactionHelper.maybeReply({embed: {
          color: 14164000,
          description: "This category does not have enough data to retrieve " + 
          " facts from."
        }});
        return;
      }
      else {
        throw err;
      }
    }

    let question = decode(questionRaw.question);

    const questionCategory = decode(questionRaw.category);

    // Edge case: A handful of true/false questions from OpenTDB end in a
    // question mark.
    if(question.endsWith("?")) question = question.slice(0, -1);

    await interactionHelper.maybeReply(`${question}\n-# *From **${questionCategory}***`);
  };
};
