/**
 * @file Type declarations relating to the trivia database and question data.
 */

/**
 * Question object from the Open Trivia Database.
 */
export interface QuestionOpenTDB {
  /**
   * Readable category name string.
   */
  category: string,
  /**
   * The correct answer. In boolean questions, this will be either
   * 'True' or 'False'.
   */
  correct_answer: string,
  difficulty: string,
  /**
   * An array of incorrect answers. Same rules as
   * {@link QuestionOpenTDB.correct_answer}
   */
  incorrect_answers: string[],
  /**
   * The question text.
   */
  question: string,
  /**
   * The format of this question, either multiple-choice or true/false (boolean).
   */
  type: "multiple" | "boolean",
}

/**
 * Question object from a database.
 */
export interface Question extends QuestionOpenTDB {
  // Identical to QuestionOpenTDB, but maintained as a separate type for
  // future-proofing purposes.
}
