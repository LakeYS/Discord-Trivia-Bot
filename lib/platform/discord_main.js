import { existsSync, readFileSync } from "fs";

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  PermissionsBitField,
  Guild,
  GuildChannel,
  GuildMember,
  Message,
  TextChannel,
  CommandInteractionOptionResolver,
  User,
  DMChannel,
  CommandInteraction,
} from "discord.js";
import { decode } from "html-entities";

import CmdCategories from "../commands/categories.js";
import CmdFact from "../commands/fact.js";
import CmdHelp from "../commands/help.js";
import CmdInvite from "../commands/invite.js";
import CmdPing from "../commands/ping.js";
import CmdPlay from "../commands/play.js";
import CmdPlayAdvanced from "../commands/play_advanced.js";
import CmdStop from "../commands/stop.js";
import { CommandDefaults } from "../config.js";
import FileDB from "../database/filedb.js";
import OpenTDB from "../database/opentdb.js";
import MergerDB from "../database/wrapper/mergerdb.js";
import Game from "../game/game.js";
import GameDebugger from "../game/game_debug.js";
import GameHandler from "../game/game_handler.js";
import Listings from "../listings_discord.js";

import {
  ReplyProperties, TriviaInstance, TriviaInteraction
} from "./instance_common.js";

// TODO: Use String.fromCharCode(65+letter) instead of this array?
const Letters = ["A", "B", "C", "D"];

const msgInternalError = "An internal error occurred while processing this command.";

function parseMsg(data) {
  if(typeof data !== "undefined" && typeof data.embed !== "undefined") {
    data.embeds = [ data.embed ];
    delete data.embed;
    return data;
  }

  return data;
}

class ReplyPropertiesDiscordAttrs {
  /**
   * Override what we consider to be the originating user for this interaction.
   * @type {User | undefined}
   */
  authorOverride;

  /**
   * The channel to use for this interaction. If undefined, the channel that
   * the interaction took place in will be used.
   * @type {number | undefined}
   */
  channelID;
}

class ReplyPropertiesDiscord extends ReplyProperties {
  /**
   * Container for Discord-specific attributes.
   * @type {ReplyPropertiesDiscordAttrs}
   */
  discord;
}

/**
 * Replacement for a command function if the command is disabled.
 * @param {TriviaInteractionDiscord} interactionHelper The interaction helper.
 */
async function CmdDisabled(interactionHelper) {
  await interactionHelper.maybeReply("This command is disabled here.", {direct: true});
}

// TriviaDiscord
// This class serves Discord-specific functionality.
export class TriviaDiscord extends TriviaInstance {
  /**
   * An object containing the function for each command, mapped to its
   * respective key (e.g. triviaPlay). At the time of instantiation, each
   * command is mapped to the generic {@link CmdDisabled}. Disabled commands
   * retain this.
   * @todo The 'playAdv' var is currently hacked into this, it should be
   * pulled out to somewhere else.
   * @type {Record<string, Function>}
   */
  commands = Object.fromEntries(Object.keys(CommandDefaults).map(
    k => [k, CmdDisabled]
  ));

  /**
   * An index of channels used for each game, if applicable.
   * @type {{gameChannels: Record<number, TextChannel>}}
   */
  discord = {
    gameChannels: {}
  };

  constructor(client, configData) {
    super(client);

    this.gameHandler = this.initGameHandler();
    this.config = configData.config;
    this.configData = configData;

    // Question cache container. See: getTriviaQuestion
    this.questions = {};

    this.restrictedChannels = [];

    // Client init
    client.on("clientReady", () => {
      // Initialize restricted channels
      var restrictedChannelsInput = this.getConfig("channel-whitelist");
      if(typeof restrictedChannelsInput !== "undefined" && restrictedChannelsInput.length !== 0) {
        client.channels.cache.forEach((channel) => {
          for(var i in restrictedChannelsInput) {
            var channelInput = restrictedChannelsInput[i];
            if(channelInput === channel.id.toString()) {
              this.restrictedChannels.push(channel.id);
            }
            else if(channelInput.toString().replace("#", "").toLowerCase() === channel.name) {
              this.restrictedChannels.push(channel.id);
            }
          }
    
        });
      }
    });

    // Convert the hex code to decimal so Discord can read it.
    this.embedCol = Buffer.from(this.getConfig("embed-color").padStart(8, "0"), "hex").readInt32BE(0);

    var allowLongAnswers = this.getConfig("database-allow-long-answers") || this.getConfig("hangman-mode");
    var Database;

    if(this.getConfig("database-merge")) {
      if(!this.config.databaseURL.startsWith("file://")) {
        throw new Error("A file path starting with 'file://' must be specified when the database merger is enabled.");
      }

      Database = MergerDB;
    }
    else {
      // Check database protocol
      if(this.config.databaseURL.startsWith("file://")) {
        Database = FileDB;
      }
      else {
        Database = OpenTDB;
      }
    }

    this.database = new Database(this.config.databaseURL, allowLongAnswers);

    
    this.database.updateGlobals(true)
    .catch((err) => {
      console.log("Failed to initialize the database. Errors may occur when attempting to start a game. The following error has occurred:");
      console.log(err);
    });

    // Database events
    this.database.on("debuglog", (str) => { this.debugLog(str); });

    if(typeof this.database === "undefined" || this.database.error) {
      console.error("Failed to load the database.");
      client.shard.send({evalStr: "process.exit();"});
    }

    this.questions = [];

    // Initialize the question cache
    if(!this.config.databaseURL.startsWith("file://")) {
      this.getTriviaQuestion(1)
      .catch((err) => {
        console.log(`An error occurred while attempting to initialize the question cache:\n ${err}`);
        console.log(err.stack);
      });
    }

    // Special handling for advanced game command.
    var playAdv = CmdPlayAdvanced(this, client);

    const prefixStr = this.getConfig("use-slash-commands") ? "/" : this.getConfig("prefix");

    this.commands = Object.fromEntries(Object.keys(CommandDefaults).map(
      k => [k, CmdDisabled]
    ));

    // @ts-ignore
    this.commands.playAdv = playAdv;

    const cfgCmds = this.config.commands;

    if(cfgCmds.triviaCategories.enabled) {
      this.commands.triviaCategories = CmdCategories(this.config);
    }
    if(cfgCmds.triviaFact.enabled) {
      this.commands.triviaFact = CmdFact(this.config, this.database, prefixStr);
    }
    if(cfgCmds.triviaHelp.enabled) {
      this.commands.triviaHelp = CmdHelp(this.config, this, client);
    }
    if(cfgCmds.triviaInvite.enabled) {
      this.commands.triviaInvite = CmdInvite();
    }
    if(cfgCmds.triviaPing.enabled) {
      this.commands.triviaPing = CmdPing(this);
    }
    if(cfgCmds.triviaPlay.enabled) {
      this.commands.triviaPlay = CmdPlay(this.config, this, prefixStr);
    }
    if(cfgCmds.triviaSetup.enabled) {
      this.commands.triviaSetup = playAdv.triviaSetup;
    }
    if(cfgCmds.triviaStop.enabled) {
      this.commands.triviaStop = CmdStop();
    }

    this.parseAdv = playAdv.parseAdv;

    // Process handling
    process.on("SIGINT", function() {
      console.log("Exit with termination signal.");
      client.destroy()
      .then(() => {
        //this.exportGame();
        process.exit();
      });
    });

    // Fired after a message is sent in the form of a channel message, interaction reply, etc.
    // msg will be a Message or an InteractionResponse.
    this.on("message_sent", (msg, msgOptions) => {
      const {
        neverDelete,
        ephemeral
      } = msgOptions ?? {};

      if(this.getConfig("auto-delete-msgs", msg.channel) && !neverDelete && !ephemeral) {
        setTimeout(() => {
          msg.delete();
        }, this.getConfig("auto-delete-msgs-timer", msg.channel));
      }
    });
  }

  /**
   * Set up events, etc. for a new game.
   * @param {Game} game 
   * @param {string} finalString The string to use to start the round.
   * @param {any} creator The game creator's discord.js object.
   * {@todo} proper type declaration.
   * @param {any} channel The game channel's discord.js object.
   * {@todo} proper type declaration.
   */
  async handleRoundInitialize(game, finalString, creator, channel) {
    const interactionHelper = game.interactionHelper;
    var msg;

    if(game.getConfig("display-pregame-rules") && game.roundCount === 0) {
      var rules = this.gameHandler.extensions.sendRules(game);
      await interactionHelper.maybeReply(rules);

      // Wait 5 seconds before starting the game
      await new Promise(resolve => game.timeout = setTimeout(resolve, 5000));
    }

    // Set a timer to reveal the answer
    // Insert updateGameButtons to precede the round end.
    game.timeout = setTimeout(async () => {
      game.endRound();
    }, game.timer);

    var components;
    if(game.gameMode === "standard") {
      components = this.buildButtons(game.question.answersDisplay, game.question.type === "boolean");
      game.buttons = components[0];
    }

    // Only attribute these messages to the person that started the game for the first round.
    // This way, we only DM them in the event of an error if it occurs upon initial game start.
    const authorOverride = game.roundCount === 0 ? creator : undefined;

    try {
      msg = await interactionHelper.maybeReply({embeds: [
        {
          color: game.color,
          image: { url: game.imageQuestion }, // If any is defined
          description: finalString
        }
      ], components}, {discord: {authorOverride, channelID: game.channelID}});
    } catch(err) {
      console.error("Error initializing round. Game will be cancelled.");
      console.log(err);
      await game.endGame();
      return;
    }

    // Cancel if the message fails to send. The reply callback and/or error
    // catch will log if something went notably wrong aside from perms, etc
    // TODO improve error handling here to be more concise?
    if(msg == null) {
      try {
        await game.endGame();
      } catch(err) {
        throw new Error("No-longer able to access the game message, and" +
          "failed to tear down the game after the error occurred.", {
            cause: err
          }
        );
      }

      throw new Error("No-longer able to access the game message." +
        " Channel/guild removed?"
      );
    }

    await game.startRound();
    game.message = msg;
    game.messageId = msg.id;
    game.roundID = msg.channel.id;

    if(game.gameMode === "hangman" && this.getConfig("hangman-hints", channel) === true) {  // DELTA: Added deactivatable hangman hints
      // Show a hint halfway through.
      // No need for special handling here because it will auto-cancel if
      // the game ends before running.
      var answer = game.question.answer; // Pre-define to avoid errors.
      setTimeout(() => {
        game.doHangmanHint(answer);
      },
      game.timer/2);
    }
  }
  
  /**
   * Set up events, etc. for a new game.
   * @param {Game} game 
   */
  async handleGameCreate(game) {
      var channel = this.client.channels.cache.find((obj) => (obj.id === game.ID));
      var creator = this.client.users.cache.find((obj) => (obj.id === game.ownerID));
      var debugUsers = game.getConfig("debug-users");
      const interactionHelper = game.interactionHelper;

      // Create game helper to cache the channel.
      this.discord.gameChannels[game.ID] = channel;
    
      if(debugUsers > 0) {
        game.debug = new GameDebugger(game);
        game.debug.createTestUsers(debugUsers);
      }
    
      // Channel no-longer exists -- either something went wrong or the channel was deleted.
      if(typeof channel === "undefined") {
        await game.endGame();
      }
    
      game.on("game_error", async (err) => {
        if(err.code === 5) {
          if (game.getConfig("database-rate-limit-mode") === true) {
            console.warn("!!! Got rate limit code!");
            console.trace();
          }

          await interactionHelper.maybeReply({embed: {
            color: 14164000,
            description: "Too many commands have been used at once. Please" +
            " wait a few moments before trying again."
          }});

          return;
        }

        if(err.code !== -1) {
          console.log(`Database query error with code ${err.code}:`);
          console.log(err);
        }
        await interactionHelper.maybeReply({embed: {
          color: 14164000,
          description: "An internal error has occurred. The database may " +
          "be inaccessible."
        }});
      });

      game.on("round_initialize", (finalString) => {
        // Error handler to ensure we catch both sync and async errors.
        // TODO This is a stopgap to fix thrown errors in e.g. hangman hints.
        //      Is there a better way to do this?
        const handleRoundInitializeError = (err) => {
          console.error("Error initializing round, game will be cancelled " +
            "and the cause will be logged below."
          );
          console.error(err);
          game.endGame()
          .catch((err) => {
            console.error("Error initializing round, and failed to" +
              " subsequently cancel the game. The cause will be logged below.");
            console.error(err);
          });
        };

        try {
          this.handleRoundInitialize(game, finalString, creator, channel)
          .catch((err) => {
            handleRoundInitializeError(err);
          });
        } catch(err) {
          handleRoundInitializeError(err);
        }
      });
    
      game.on("round_end", async (endInfo) => {
        // Only send a message when one exists and is needed. The final round message is handled by game_end.
        var doMessage = endInfo.str !== "" && endInfo.str != null;

        // Disable the updating of buttons if the message will be deleted.
        if(!this.getConfig("auto-delete-msgs") || this.getConfig("auto-delete-msgs-timer") > this.getConfig("round-length")) {
          await this.updateGameButtons(game);
        }
    
        if(!endInfo.gameIsEnding) {
          game.timeout = setTimeout(() => {
            game.initializeRound();
          }, endInfo.roundTimeout);
        }

        // Role assignment
        if(typeof channel.guild !== "undefined") {
          var roleName = game.getConfig("participant-role-name")?.toLowerCase();
          let role;
          if (roleName != null && roleName !== "") {
            role = channel.guild.roles.cache.find(
              role => role.name.toLowerCase() === roleName
            );
          }

          if(typeof role !== "undefined" && game.getConfig("participant-role-points-required") !== -1) {
            for(var userId in game.usersActive) {
              var score = game.scores[userId];
              var member = channel.guild.members.cache.find(member => member.user.id === userId);
    
              if(typeof member === "undefined") {
                console.warn(`Failed to identify user ${userId} for role assignment! Role will not be assigned.`);
                return;
              }

              if(score >= game.getConfig("participant-role-points-required")) {
                member.roles.add(role);
                this.debugLog(`Assigning role to ${member.user.username}.`);
              }
            }
          }
        }

        if(doMessage) {
          try {
            let msg = await interactionHelper.maybeReply({embed: {
              color: game.color,
              image: {url: game.imageAnswer}, // If any is defined
              description: endInfo.str
            }});

            // Cancel if the message didn't go out.
            // This typically happens if the bot does not have permission to start the game.
            // If something else went wrong, an error will be thrown or something will be
            // logged by the interaction helper callback.
            if(msg === null) return;
          }
          catch(err) {
            console.log("Unexpected error sending game message. Aborting game.");
            console.log(err);
            await game.endGame();
          }
        }
      });
    
      game.on("game_end", async (msg) => {
        if(typeof msg !== "undefined") {
          await interactionHelper.maybeReply({embed: {
            color: this.embedCol,
            description: msg
          }});
        }
      });
    
      // Msg: Discord.js message object
      game.on("game_msg", async (msg) => {
        await interactionHelper.maybeReply(msg);
      });
  }
  
  // initGameHandler()
  initGameHandler() {
    this.gameHandler = new GameHandler(this);

    // GameHandler init
    this.gameHandler.on("game_create", (game) => this.handleGameCreate(game));

    return this.gameHandler;
  }

  // getConfig(value, channel, guild)
  // channel: Unique identifier for the channel. If blank, falls back to guild.
  //          If detected as a discord.js TextChannel object, automatically fills the
  //          ID for itself and the guild.
  // guild: Unique identifier for the server. If blank, falls back to global.
  getConfig(value, channel, guild) {
    if(typeof channel !== "undefined") {
      // discord.js class auto-detection
      if(channel.type === ChannelType.GuildText) {
        guild = channel.guild.id;
        channel = channel.id;
      }
      else if(channel.type === ChannelType.DM) {
        channel = channel.id;
      }
    }

    // "channel" refers to the channel's ID.

    var file = `../../Options/config_${channel}.json`;
    if(typeof channel !== "undefined" && existsSync(file)) {
      // If data is already in the cache, return it from there.
      if(typeof this.configLocal[channel][value] !== "undefined") {
        return this.configLocal[channel][value];
      }
      
      // If the data isn't in the cache, load it from file.
      if(this.configData.localOptions.includes(value)) {
        var currentConfig;
        try {
          currentConfig = readFileSync(file).toString();

          currentConfig = JSON.parse(currentConfig);

          // Cache the data so it doesn't need to be re-read.
          // This also eliminates issues if the file is changed without restarting.
          this.configLocal[channel] = currentConfig;

          // If the value doesn't exist, will attempt to fall back to global
          if(typeof currentConfig[value] !== "undefined") {
            return currentConfig[value];
          }
        } catch(error) {
          // If this fails, fall back to default config and drop an error in the console.
          console.log(`Failed to retrieve config option "${value}". Default option will be used instead.`);
          console.log(error.stack);
        }
      }
    }

    guild;

    if(value.toLowerCase().includes("token")) {
      throw new Error("Attempting to retrieve a token through getConfig. This may indicate a bad module or other security risk.");
    }

    return this.config[value];
  }

  async postStat(stat, value) {
    try {
      var post = { stats: {}};
      post.stats[stat] = value;
      await this.client.shard.send(post);
    }
    catch(err) {
      console.warn(`Failed to post stat ${stat}: ${err}`);
    }
  }

  // getTriviaQuestion
  // Returns a promise, fetches a random question from the database.
  // If initial is set to true, a question will not be returned. (For initializing the cache)
  // If tokenChannel is specified (must be a discord.js TextChannel object), a token will be generated and used.
  // TODO: We need to migrate this to event emitter format in order to iron out the tokenChannel usage
  async getTriviaQuestion(reply, initial, tokenChannelID, tokenRetry, isFirstQuestion, category, typeInput, difficultyInput) {
    var length = this.questions.length;
    var toReturn;

    var tokenChannel = this.client.channels.cache.find((obj) => (obj.id === tokenChannelID)); // TODO: Temporary

    // Check if there are custom arguments
    var isCustom = false;
    if(typeof category !== "undefined" || typeof typeInput !== "undefined" || typeof difficultyInput !== "undefined") {
      isCustom = true;
    }

    // To keep the question response quick, the bot always stays one question ahead.
    // This way, we're never waiting for the database to respond.
    if(typeof length === "undefined" || length < 2 || isCustom) {
      // We need a new question, either due to an empty cache or because we need a specific category.
      var options = {};
      options.category = category; // Pass through the category, even if it's undefined.

      if(isCustom || this.config.databaseURL.startsWith("file://")) {
        options.amount = 1;
      }
      else {
        options.amount = this.getConfig("database-cache-size");
      }

      options.type = typeInput;
      options.difficulty = difficultyInput;

      // Get a token if one is requested.
      var token;
      if(typeof tokenChannel !== "undefined") {
        try {
          token = await this.database.getTokenByIdentifier(tokenChannel.id);

          if(this.getConfig("debug-mode")) {
            reply({content: `*DB Token: ${token}*`});
          }
        } catch(error) {
          // Something went wrong. We'll display a warning but we won't cancel the game.
          console.log(`Failed to generate token for channel ${tokenChannel.id}: ${error.message}`);
          console.log(error.stack);

          // Skip display of session token messages if a pre-defined error message has been written.
          if(typeof this.maintenanceMsg !== "string") {
            reply({embed: {
              color: 14164000,
              description: `Error: Failed to generate a session token for this channel. You may see repeating questions. (${error.message})`
            }});
          }
        }

        if(typeof token !== "undefined" && (isCustom || this.config.databaseURL.startsWith("file://")) ) {
          // Set the token and continue.
          options.token = token;
        }
      }

      var json = {};
      var err;
      try {
        json = await this.database.fetchQuestions(options);

        if(this.getConfig("debug-database-flush") && !tokenRetry && typeof token !== "undefined") {
          err = new Error("Token override");
          err.code = 4;
          throw err;
        }
      } catch(error) {
        if(error.code === 4 && typeof token !== "undefined") {
          // Token empty, reset it and start over.
          if(tokenRetry !== 1) {
            try {
              await this.database.resetToken(token);
            } catch(error) {
              console.warn("Failed to reset token due to an internal error.");
              throw error;
            }

            if(!isFirstQuestion) {
              if(typeof category === "undefined") {
                reply({content: "You've played all of the available questions! Questions will start to repeat."});
              }
              else {
                reply({content: "You've played all of the questions in this category! Questions will start to repeat."});
              }
            }

            // Start over now that we have a token.
            return await this.getTriviaQuestion(reply, initial, tokenChannelID, 1, isFirstQuestion, category, typeInput, difficultyInput);
          }
          else {
            if(isFirstQuestion) {
              err = new Error("There are no questions available under the current configuration.");
              err.code = -1;
              throw err;
            }
            else {
              // This shouldn't ever happen.
              throw new Error("Token reset loop.", { cause: error });
            }
          }
        }
        else {
          // If an override has been set, show a shortened message instead
          if(typeof this.maintenanceMsg !== "string") {
            console.log("Received error from the trivia database with code " + error.code);
            console.log(error);
            console.log(json);
          }
          else {
            console.log("Error from trivia database, displaying canned response");
          }

          // Delete the token so we'll generate a new one next time.
          // This is to fix the game in case the cached token is invalid.
          if(typeof token !== "undefined") {
            delete this.database.tokens[tokenChannel.id];
          }

          // Author is passed through; this.send will handle it if author is undefined.
          throw error;
        }
      }
      finally {
        this.questions = json;
      }
    }

    if(!initial) {
      // Just in case, check the cached question count first.
      if(this.questions.length < 1) {
        throw new Error("Received empty response while attempting to retrieve a Trivia question.");
      }
      else {
        toReturn = this.questions[0];

        delete this.questions[0];
        this.questions = this.questions.filter((val) => Object.keys(val).length !== 0);

        return toReturn;
      }
    }
  }

  /**
   * Invokes a command.
   * 
   * @param {string} cmd - The name of the command
   * @param {TriviaInteractionDiscord} interactionHelper - Callback for
   * replying to the command within the channel.
   * @param {import("discord.js").Channel} channel - The channel we are operating
   * in.
   * @param {User} user - The user we are handling.
   * @param {GuildMember} [member] - The guild member if not in a DM.
   * @param {Guild} [guild] - The guild we are operating in.
   * @param {Message} [msg] - 
   * @param {CommandInteractionOptionResolver} [args] - Optional args with the command, such as the category selection for the play command
   * @returns {Promise<void>}
   */
  async doCommand(cmd, interactionHelper, channel, user, member, guild, msg, args) {
    const isAdmin = this.checkAdmin(channel, member);
    var game = this.gameHandler.getActiveGame(channel.id);
    var commands = this.commands;
    cmd = cmd.toUpperCase();

    const isDM = channel.type === ChannelType.DM;
  
    if(cmd.startsWith("STOP")) {
      if(this.config.commands.triviaStop.enabled === false) {
        await CmdDisabled(interactionHelper);
        return;
      }

      if(msg != null) {
        // Non-slash command specific
        var stopChannel = msg.channel;

        // advGameExists (function)
        var advGameExists = this.commands.playAdv.advGameExists;
    
        // Functions for admins
        if(isAdmin) {
          // Cancel advanced game setup if there is one
          if(advGameExists(stopChannel.id)) {
            this.commands.playAdv.cancelAdvGame(stopChannel.id);
            await this.send(stopChannel, void 0, "Game setup cancelled.");
      
            return;
          }
    
          // Check if the input is for another channel.
          var channelInput = cmd.replace("STOP ","");
          if(channelInput !== "STOP" && msg.channel.type === ChannelType.GuildText) {
            // TODO Pull some of this channel-finding functionality into commands.triviaStop?
            var idInput = channelInput.replace("<#","").replace(">","");
            stopChannel = msg.guild.channels.cache.find((obj) => (obj.id === idInput));
            const stopGame = this.gameHandler.getActiveGame(stopChannel.id);
    
            if(stopChannel === null || typeof stopChannel === "undefined") {
              await this.send(msg.channel, msg.author, `Could not find that channel. Check input and try again. (Example: <#${msg.channel.id}>)`);
              return;
            }
            else if(stopGame == null && !advGameExists(stopChannel.id)) {
              await this.send(msg.channel, msg.author, "There is no game running in that channel.");
              return;
            }
            else {
              await this.send(msg.channel, msg.author, `Stopping game in channel <#${stopChannel.id}>`);
              // No return here, need to actually stop the game below.
            }

            await commands.triviaStop(interactionHelper, stopGame, isAdmin);
          } else {
            const stopGame = this.gameHandler.getActiveGame(msg.channel.id);
            await commands.triviaStop(interactionHelper, stopGame, isAdmin);
          }
        }
      } else {
        // Slash commands
        const channelArgInput = args.getChannel("channel");
        stopChannel = channelArgInput ?? channel;
        const stopGame = this.gameHandler.getActiveGame(stopChannel.id);
        await commands.triviaStop(interactionHelper, stopGame, isAdmin);
      }
    } else if(cmd.startsWith("PLAY ADVANCED") || (this.getConfig("use-slash-commands") && cmd === "SETUP")) {
      if(typeof game !== "undefined" && game.inProgress) {
        return;
      }
  
      await commands.triviaSetup(
        interactionHelper,
        void 0,
        channel.id,
        channel,
        user,
        cmd.replace("PLAY ADVANCED",""),
        undefined,
        undefined,
        args
      );
    } else if(cmd.startsWith("FACT")) {
      const categoryInput = msg === null ?
        args.getString("category") : cmd.replace("FACT ","");

      await commands.triviaFact(interactionHelper, categoryInput);
      await this.postStat("commandFactCount", 1);
    } else if(cmd.startsWith("PLAY HANGMAN ") || cmd === "PLAY HANGMAN" || (msg === null && cmd === "HANGMAN")) {
      const categoryInput = msg === null ?
        args.getString("category") : cmd.replace("PLAY HANGMAN ","");
  
      if(this.getConfig("databaseURL") === "https://opentdb.com") {
        await interactionHelper.maybeReply("*(Beware: Some questions from OpenTDB are not designed for hangman-style gameplay)*");
      }
      
      await commands.triviaPlay(
        interactionHelper,
        channel.id,
        user.id,
        guild,
        categoryInput, 
        "hangman"
      );
      await this.postStat("commandPlayHangmanCount", 1);
    } else if(cmd === "HELP") {
      await commands.triviaHelp(interactionHelper, this.database);
    } else if(cmd === "INVITE") {
      commands.triviaInvite(interactionHelper);
    } else if(cmd.startsWith("PLAY ") || cmd === "PLAY") {
      const categoryInput = msg === null ?
        args.getString("category") : cmd.replace("PLAY ","");
      var mode;

      if(this.getConfig("hangman-mode")) {
        mode = "hangman";
      }

      await commands.triviaPlay(
        interactionHelper,
        channel.id,
        user.id,
        guild,
        categoryInput,
        mode
      );
    } else if(cmd === "CATEGORIES") {
      await commands.triviaCategories(interactionHelper, isDM, this);
    } else if(cmd === "PING") {
      await commands.triviaPing(interactionHelper);
    } else if(cmd === "PONG") {
      await commands.triviaPing(interactionHelper, true);
    }
  }

  /**
   * Check if a member has admin permissions.
   *
   * @param {GuildChannel|DMChannel} channel The channel to check within.
   * @param {GuildMember} [member] The member to test if in a guild channel. Will produce an error if no member is specified and this is a guild channel. 
   * @returns {boolean} Whether the member is admin.
   */
  checkAdmin(channel, member) {
    if(this.getConfig("disable-admin-commands", channel) === true) {
      // Always false because admin commands are disabled.
      return false;
    }

    if(channel.type === ChannelType.DM) {
      // Admin if the game is run in a DM.
      return true;
    } else {
      if(member == null) {
        throw new Error("Cannot check a guild channel without specifying a member.");
      }

      if(member.permissions?.has(PermissionsBitField.Flags.ManageGuild)) {
        // Admin if there is a valid member object and they have permission.
        return true;
      } else if(this.getConfig("command-whitelist", channel).length > 0) {
        // By this point, we know this person is whitelisted - auto admin
        return true;
      }
    }

    // None of the criteria was met - default to false.
    return false;
  }

  /**
   * 
   * @param {string} commandName The name of the command in plaintext.
   * @param {CommandInteraction} interaction The slash command interaction to handle.
   * @returns {Promise<Message<boolean>> | null | void} The message promise if available.
   */
  async parseSlash(commandName, interaction) {
    // Track this per interaction that we initiate.
    var interactionReplySent = false;

    // TODO duplicated from the parseText function. Consolidate somewhere else?
    // Check the channel whitelist before proceeding.
    if(this.restrictedChannels.length !== 0) {
      // Cancel if the channel isn't on the whitelist.
      if(this.restrictedChannels.indexOf(interaction.channel.id) === -1) {
        await interaction.reply({
          content: "Trivia commands are disabled in this channel.",
          flags: ["Ephemeral"]
        });
        return;
      }
    }

    // TODO This is an ugly hack for deferring commands for high-traffic use.
    // This falls apart if ephemeral messages are used, thus it is dependent
    // on these hardcoded commands not using ephemeral replies.
    /**
     * @type {CommandInteraction<import("discord.js").CacheType>["reply"] |
     * CommandInteraction<import("discord.js").CacheType>["editReply"]
     * }
     */
    let reply = interaction.reply.bind(interaction);
    const cmd = interaction.commandName;

    if (this.getConfig("database-rate-limit-mode") === true) {
      if(cmd === "setup" || cmd === "hangman" || cmd === "play" || cmd === "fact") {
        await interaction.deferReply();
        reply = interaction.editReply.bind(interaction);
      }
    }

    const isDM = interaction.channel.type === ChannelType.DM;

    const replyCallbackDirect = async (response) => {
      var msg = parseMsg(response);

      let modifiedResponse;
      if(typeof msg === "object") {
        modifiedResponse = {
          ...msg,
          flags: ["Ephemeral"]
        };
      } else {
        modifiedResponse = {
          content: msg,
          flags: ["Ephemeral"]
        };
      }


      try {
        interactionReplySent = true;
        return await reply(modifiedResponse);
      } catch(err) {
        console.error("Failed to direct reply to a message:", err);
        return null;
      }
    };

    /**
     * Callback handling the main logic for sending messages.
     * 
     * Note that this will sometimes chain into using replyCallbackDirect.
     *
     * @param {string | import("discord.js").BaseMessageOptions} response
     *  The response to send to Discord.
     * @param {ReplyPropertiesDiscord} [props] Properties to apply to the
     * response.
     * @returns {Promise<Message>} The message (simple passthrough of the
     * response from discord.js)
     */
    const replyCallback = async (response, props) => {
      var msg = parseMsg(response); // TODO ?? rework or clarify this

      const channel = this.#getSendingChannel(interaction.channel, props?.discord?.channelID);
  
      const handleError = async (error) => {
        if(error.message.includes("Missing Permissions")) {
          const message = "TriviaBot does not have sufficient permissions to run in this channel."
          + " The permissions required are \"View Channel\" \"Send Messages\" and \"Embed Links\".";

          try {
            // Use an ephemeral message if possible. Otherwise, DM the initiator of the command.
            if(!interactionReplySent && !interaction.replied) {
              await replyCallbackDirect(message);
            }
            else {
              // In the rare event we DM the user -- for example, if an admin turns off permissions mid-game.
              await interaction.user.send(message);
            }
            return true;
          } catch(err) {
            console.error(`Failed permissions check for interaction, and additionally failed to reply with error message: ${err}`);
            return false;
          }
        }
      };

      let hasChannelPerms;
      
      if(isDM) {
        hasChannelPerms = true;
      } else {
          const member = interaction.guild.members.me;
          const perms = channel.permissionsFor(member);
    
          hasChannelPerms = perms.has([
            PermissionsBitField.Flags.SendMessages,
            PermissionsBitField.Flags.EmbedLinks,
            PermissionsBitField.Flags.ViewChannel
          ]);
      }

      if(!hasChannelPerms) {
        await handleError(new Error("Missing Permissions for TriviaBot"));
        return null;
      }

      if(!interactionReplySent && !interaction.replied) {
        interactionReplySent = true;
        try {
          const replyData = typeof msg === "string" ? {content: msg} : msg;
          const res = await reply({...replyData, withResponse: true});
          this.emit("message_sent", res);
        }
        catch(err) {
          console.error("Failed to respond to a command in time: ", err);
        }

        try {
          return await interaction.fetchReply();
        } catch(err) {
          console.error("Failed to fetch reply to interaction ", interaction?.id);
          console.log(err);
          return null;
        }
      } else {
        let interactionResponse = null;
        try {
          // Returns a message
          interactionResponse = await channel.send(msg);
          this.emit("message_sent", interactionResponse);
        }
        catch(err) {
          if(!(await handleError(err))) {
          console.error("Failed to follow up to a command: ", err);
            return null;
          }
        }

        return interactionResponse;
      }
    };

    // Config check before we proceed any further
    if(!this.getConfig("use-slash-commands", interaction.channel)) {
      const prefix = this.getConfig("prefix", interaction.channel);
      console.warn("Warning: Got slash command attempt while commands are " + 
        "disabled. Command will be ignored with a message to the user. See " +
        "the link below for more information." +
        "\nhttps://lakeys.net/triviabot/install#commonErrors-userRanSlash");
      await reply({
        content: "This bot is using text commands instead of slash commands." +
          `Try \`${prefix}help\`, etc. instead.`,
        flags: ["Ephemeral"]
      });

      return null;
    }

    const interactionHelper = new TriviaInteractionDiscord(replyCallback, replyCallbackDirect);

    try {
      await this.doCommand(
        cmd,
        interactionHelper,
        interaction.channel,
        interaction.user,
        interaction.member,
        interaction.guild,
        null,
        interaction.options
      );
    } catch(err) {
      await interactionHelper.maybeReply(msgInternalError);
      console.error("Slash command halted with error:");
      console.error(err);
    }
  }

  /**
   * 
   * @param {string} str The message text to handle.
   * @param {Message} msg The message object to handle.
   * @returns {any} The message send response.
   */
  async parseText(str, msg) {
    // No games in fallback mode
    if(this.isFallbackMode(msg.channel.id)) {
      return;
    }

    // Str is always uppercase
    var id = msg.channel.id;
    var game = this.gameHandler.getActiveGame(id);
    var gameExists = typeof game !== "undefined";

    // Other bots can't use commands
    if(msg.author.bot === true && this.getConfig("allow-bots") !== true) {
      return;
    }

    var prefix = this.getConfig("prefix").toUpperCase();

    // ## Answers ##
    // Check for letters
    if(gameExists && game.gameMode !== "standard") {
      var name = this.filterName(msg.member !== null?msg.member.displayName:msg.author.username);
      var parse;

      if(game.gameMode === "hangman") {
        parse = this.parseAnswerHangman;
      }
      else {
        parse = this.parseAnswer;
      }

      var parsed = parse(game, str, msg.author.id, name);

      if(parsed !== -1) {
        if(game.getConfig("auto-delete-answers", msg.channel) && !game.isDMGame) { // TODO
          setTimeout(() => {
            msg.delete()
            .catch((err) => {
              if(err.message !== "Missing Permissions") {
                console.log(err);
                console.log("Failed to delete player answer: " + err.message);
              }
            });
          },this.getConfig("auto-delete-answers-timer", msg.channel));
        }

        return;
      }
    }

    // Check for command whitelist permissions before proceeding.
    var cmdWhitelist = this.getConfig("command-whitelist", msg.channel);
    var whitelistActive = (typeof cmdWhitelist !== "undefined" && cmdWhitelist.length !== 0);
    var isWhitelisted = (cmdWhitelist.indexOf(msg.author.tag) !== -1 || cmdWhitelist.indexOf(msg.author.id) !== -1);
    if(whitelistActive && !isWhitelisted) {
      return;
    }

    // Check the channel whitelist before proceeding.
    if(this.restrictedChannels.length !== 0) {
      // Cancel if the channel isn't on the whitelist.
      if(this.restrictedChannels.indexOf(msg.channel.id) === -1) {
        return;
      }
    }

    const isAdmin = msg.member && this.checkAdmin(msg.channel, msg.member);

    // ## Advanced Game Args ##
    await this.parseAdv(id, msg, isAdmin);

    /**
     * Reply callback function for text chat.
     *
     * @param {string | import("discord.js").BaseMessageOptions} response 
     * @param {ReplyPropertiesDiscord} [props] 
     * @returns {object} The message data, passed from this.send().
     */
    const replyCallback = (response, props) => {
      const channel = this.#getSendingChannel(msg.channel, props?.discord?.channelID);
      return this.send(channel, props?.discord?.authorOverride ?? msg.author, parseMsg(response), undefined, props?.noAutoDelete);
    };

    const replyCallbackDirect = async (response) => {
      await this.send(msg.author, null, response);
    };

    const interactionHelper = new TriviaInteractionDiscord(replyCallback, replyCallbackDirect);

    // # Text Commands # 
    // Anything past this point requires use-slash-commands to be off.
    if(this.getConfig("use-slash-commands")) {
      return;
    }

    // ## Help Command Parser ##
    if(
      this.config.commands.triviaHelp.enabled && (
        str === prefix + "HELP" ||
        str.includes(`<@!${this.client.user.id}>`)
      )
    ) {
      this.commands.triviaHelp(interactionHelper, this.database);
      return;
    }

    // ## Normal Commands ##
    // If the string starts with the specified prefix (converted to uppercase)
    if(str.startsWith(prefix)) {
      var cmd = str.replace(prefix, "");
      try {
        await this.doCommand(cmd, interactionHelper, msg.channel, msg.author, msg.member ?? undefined, msg.guild ?? undefined, msg);
      } catch(err) {
        console.error("Text command halted with error:");
        console.error(err);

        await interactionHelper.maybeReply(msgInternalError);
      }
    }
  }

  doMaintenanceShutdown() {
    console.log(`Clearing ${this.gameHandler.getGameCount()} games on shard ${this.client.shard.ids}`);
    var gameDump = this.gameHandler.dumpGames();
    
    Object.keys(gameDump).forEach((key) => {
      var game = this.gameHandler.getActiveGame(key);
      game.endGame();
  
      game.broadcast("TriviaBot is being temporarily shut down for maintenance. Please try again in a few minutes.");
    });
  
    return;
  }

  filterName(name) {
    // Pass an escape character to Discord for this set of characters
    name = name.replace(/https:\/\//g, "https\\://");
    name = name.replace(/http:\/\//g, "http\\://");
    return name.replace(/[@*_`<>[\]<>]/g, "\\$&");
  }
  
  debugLog(str) {
    if(this.getConfig("debug-log")) {
      console.log("[Trivia Debug]", str);
    }
  }

  /**
   * Generic message sending function.
   * This is to avoid repeating the same error catchers throughout the script.
   *
   * @param {TextChannel | DMChannel | User} channel The channel to send to.
   * @param {User} [author] Author (Omit to prevent error messages from going to the author's DMs)
   * @param {string | any} msg Message Object. TODO more explicit type
   * @param {Function} [callback]
   * @param {boolean} [neverDelete] If enabled, message will not auto-delete even if configured to.
   * @returns {Promise<Message>} The message data.
   */
  async send(channel, author, msg, callback, neverDelete) {
    let msgResult;
    try {
      msgResult = await channel.send(parseMsg(msg));
    } catch(err) {
      if(typeof author === "undefined") {
        console.warn("Failed to send message to channel, user object nonexistent or not provided. Err: " + err.message);
        console.trace();
        console.log(msg);
        return;
      }

      if(channel.type === ChannelType.DM) {
        console.warn(`Failed to send message to user ${author.id}. (already in DM)`);
        return;
      }
      
      var str = "";
      var known = false;
      if(err.message.includes("Missing Permissions")) {
        str = "\n\nThe bot does not have sufficient permission to send messages in this channel. This bot requires the \"Send Messages\" and \"Embed Links\" permissions in order to work.";
        known = true;
      }

      if(err.message.includes("Missing Access")) {
        str = "\n\nThe bot does not have permission to view this channel. Ensure that TriviaBot has the \"View Channel\" permission for this channel.";
        known = true;
      }

      if(!known) {
        console.error(`Error sending a message: ${err.message}`);
        console.trace();
      }

      author.send({embeds: [{
        color: 14164000,
        description: `TriviaBot is unable to send messages in this channel:\n${err.message.replace("DiscordAPIError: ","")} ${str}`
      }]})
      .catch((err) => {
        console.warn(`Failed to send message to user ${author.id}, DM failed. Dumping message data...`);
        console.log(err);
        console.log(msg);
        console.log("Dumped message data.");
      });
      return null;
    }

    this.emit("message_sent", msgResult, { neverDelete });
    
    return msgResult;
  }

  isFallbackMode(channel) {
    if(this.getConfig("fallback-mode")) {
      if(typeof this.getConfig("fallback-exceptions") !== "undefined" && this.getConfig("fallback-exceptions").indexOf(channel) !== -1) {
        // Return if specified channel is an exception
        return;
      }
      else {
        return true;
      }
    }
  }
  
  async updateGameButtons(game) {
    if(typeof game.buttons !== "undefined") {
      // Button handling
      for(let i in game.buttons.components) {
        if(typeof game.buttons.components[i] === "undefined") {
          console.warn(`Failed to retrieve component ${i} for game ${game.ID}. Buttons may not appear correctly.`);
          break;
        }
  
        var style = ButtonStyle.Secondary;

        if(game.getConfig("reveal-answers") && parseInt(i) === game.question.displayCorrectID) {
          style = ButtonStyle.Success;
        }
  
        game.buttons.components[i].setDisabled(true);
        game.buttons.components[i].setStyle(style);
      }

      if(typeof game.message === "undefined") {
        console.warn(`Failed to retrieve message for game ${game.id}. Game message may not update correctly.`);
        return;
      }
  
      var edit = { components: [ game.buttons ] };
      if(game.message.content !== "") {
        edit.content = game.message.content;
      }
  
      if(game.message.embeds.length !== 0) {
        edit.embeds = game.message.embeds;
      }
  
      // Wait for the message to edit, up to a timeout of 1000ms. After which, we will display a warning and continue.
      var timeout = new Promise((resolve) => { setTimeout(() => { resolve("TIMEDOUT"); }, 1000);});
      var editDone;
      try {
        editDone = await Promise.race([timeout, game.message.edit(edit)]);
      } 
      catch(err) {
        console.warn(err);
        console.warn(`Failed to edit game message in channel ${game.ID} (see` +
          " above error). Message may have been deleted. This will be " +
          "ignored.");
      }
  
      if(editDone === "TIMEDOUT") {
        console.warn(`Timed out while ending round for game ${game.ID}.`);
      }
    }
  }
  
  formatStr(str) {
    str = decode(str);
    str = str.replace(/_/g, "\\_");
  
    return str;
  }
  
  // # parseAnswerHangman # //
  parseAnswerHangman(game, str, userId, username) {
    var input = str.toLowerCase();
    // Decode and remove all non-alphabetical characters
    var answer = game.formatStr(game.question.answer).toLowerCase().replace(/\W/g, "");
  
    // Return -1 if the input is a command.
    // If the input is much longer than the actual answer, assume that it is not an attempt to answer.
    if(input.startsWith(game.getConfig("prefix")) || input.length > answer.length*2) {
      return -1;
    }
  
    // Pass whether or not the answer is a match.
    return game.submitAnswer(userId, username, input.replace(/\W/g, "") === answer);
  }
  
  // # this.parseAnswer # //
  // Parses a user's letter answer and scores it accordingly.
  // Str: Letter answer -- userId: User identifier -- username: User screen name
  //    If undefined, automatically considered incorrect. If null, automatically considered correct.
  // scoreValue: Score value from the config file.
  parseAnswer(game, str, userId, username) {
    if(!game.inRound) {
      // Return -1 since there is no game.
      return -1;
    }
  
    // undefined, null, or A-D are considered valid inputs for parsing
    if(typeof str === "undefined" || str === null || str === "A" || str === "B" || (game.question.isTrueFalse !== 1 && (str === "C"|| str === "D"))) {
      var isCorrect = false;
  
      // Check if the answer is not undefined and is correct.
      // undefined or an invalid value are automatically considered incorrect. null is automatically correct.
      if(str === Letters[game.question.displayCorrectID] || str === null) {
        isCorrect = true;
      }
  
      game.submitAnswer(userId, username, isCorrect);
    }
    else {
      // Return -1 to indicate that the input is NOT a valid answer
      return -1;
    }
  }
  
  // Creates button components.
  // Returns the button action row, and an array of the button components, with the one for the correct answer first.
  buildButtons(answers) {
    var buttons = new ActionRowBuilder();
  
    for(var i = 0; i <= answers.length-1; i++) {
      var style, text;
  
      text = `${Letters[i]}: ${this.formatStr(answers[i])}`;
      style = ButtonStyle.Secondary;
  
      if(text.length > 80) {
        text = text.slice(0, 77);
        text = `${text}...`;
      }
  
      buttons.addComponents(
        new ButtonBuilder()
        .setCustomId("answer_" + Letters[i])
        .setLabel(this.formatStr(text))
        .setStyle(style),
      );
    }
  
    return [ buttons ];
  }
  
  // Detect button answers
  async buttonPress(interaction, answer, userId, username) {
    var game = this.gameHandler.getActiveGame(interaction.channel.id);
  
    // Return -1 to indicate that this is not a valid round.
    if(typeof game === "undefined" || interaction.message.id !== game.messageId || !game.inRound) return -1;

    // If they already answered and configured to do so, don't accept subsequent answers.
    if(game.getConfig("accept-first-answer-only", interaction.channel.id) && typeof game.usersActive[userId] !== "undefined") {
      const msg = await interaction.reply({content: "You have already answered this question.", flags: ["Ephemeral"]});
      this.emit("message_sent", msg, {flags: ["Ephemeral"]});
      return;
    }

    this.parseAnswer(game, answer, userId, username, this.getConfig("score-value", interaction.message.channel));
    return Object.keys(game.usersActive).length;
  }
  
  async postStats() {
    var listings = new Listings(this.client.user.id, this.client.shard.ids);
    for(var site in this.config["listing-tokens"]) {
      listings.setToken(site, this.config["listing-tokens"][site]);
    }
  
    if(this.client.shard.ids[0] === this.client.shard.count-1) {
      var countArray = await this.client.shard.fetchClientValues("guilds.cache.size");
      var guildCount = countArray.reduce((prev, val) => prev + val, 0);
      var shardCount = this.client.shard.ids.length;
  
      await listings.postBotStats(guildCount, shardCount);
    }
  }

  /**
   * Determine which channel we should be operating in.
   *
   * @param {import("discord.js").Channel} interactionChannel The channel that generated this
   * interaction. Derive from interaction, message, etc.
   * @param {number} [maybeDestinationChannelID] If applicable, the ID of the
   * intended destination channel.
   *
   * @returns {import("discord.js").Channel} The channel object to use.
   */
  #getSendingChannel(interactionChannel, maybeDestinationChannelID) {
    const maybeGameChannel = this.discord.gameChannels[maybeDestinationChannelID];
    let channel = interactionChannel;

    // For Discord, game ID === channel ID. Use the cache if it's in a different channel.
    if (maybeGameChannel != null && channel.id !== maybeGameChannel.id) {
      channel = maybeGameChannel;
    }

    return channel;
  }
}

export class TriviaInteractionDiscord extends TriviaInteraction {
  /**
   * The game ID, if applicable. Doubles as the channel ID for referencing via Discord.
   * @type {number | undefined}
   */
  gameID;

  /**
   * The Discord.js interaction object.
   *
   * @type {import("discord.js").Interaction | undefined}
   */
  interaction;

  /**
   * Callback for replying to the command within the channel.
   *
   * @type {(
   *  msg: string | import("discord.js").BaseMessageOptions,
   *  props: ReplyPropertiesDiscord
   * ) => Promise<void>}
   */
  replyCallback;

  /**
   * Callback for replying to the command as a private or ephemeral message.
   * In slash command mode, this will use an ephemeral message. For text
   * commands, it will be a DM to the user if available.
   *
   * @type {(
   *  msg: string | import("discord.js").BaseMessageOptions,
   *  authorOverride?: User
   * ) => Promise<void>}
   */
  replyCallbackDirect;

  /**
   * Construct an interaction helper.
   *
   * @param {typeof this.replyCallback} replyCallback The reply callback to
   * use.
   * @param {typeof this.replyCallback} replyCallback The reply callback to
   * use for direct messages.
   * @param replyCallbackDirect
   */
  constructor(replyCallback, replyCallbackDirect) {
    super();

    this.replyCallback = replyCallback;
    this.replyCallbackDirect = replyCallbackDirect;
  }

  /**
   * Respond to an interaction.
   * 
   * @param {string | object} response The response to send.
   * @param {ReplyPropertiesDiscord} [props] Properties to apply to the
   * response.
   */
  maybeReply(response, props) {
    // Retain the game ID.
    if(this.gameID == null && props?.discord?.channelID != null) {
      this.gameID = props.discord.channelID;
    }

    // Amend props with the game ID if applicable.
    const propsOutput = {
      ...props,
      discord: {
        channelID: this.gameID,
        ...props?.discord,
      }
    };

    if (props?.direct) {
      return this.replyCallbackDirect(response);
    } else {
      return this.replyCallback(response, propsOutput);
    }
  }
}

process.on("exit", (code) => {
  if(code !== 0) {
    console.log("Exit with non-zero code, exporting game data...");
    //this.exportGame();
  }
});
