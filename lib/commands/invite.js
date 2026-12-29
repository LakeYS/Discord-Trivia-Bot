import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";

/**
 * Invite command export.
 * @returns {Function} The ping command function.
 */
export default () => {
  /**
   * Simple command that allows the user to invite the bot to their own server.
   * @param {any} interactionHelper The interaction handler.
   */
  return async function doTriviaInvite(interactionHelper) {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
      .setLabel("Add this bot to your server")
      .setURL("https://discord.com/oauth2/authorize?client_id=337654994461261825&scope=bot%20applications.commands&permissions=355392&response_type=code&redirect_uri=https%3A%2F%2Fdiscord.gg%2Fs3vCQba")
      .setStyle(ButtonStyle.Link),
    );

    await interactionHelper.maybeReply({components: [row]}, {direct: true});
  };
};