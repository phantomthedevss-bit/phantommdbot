const URL_PATTERN = /https?:\/\/\S+/i;

function readText(message) {
  const content = message?.message;
  if (!content) return "";
  return (
    content.conversation ??
    content.extendedTextMessage?.text ??
    content.imageMessage?.caption ??
    content.videoMessage?.caption ??
    content.documentMessage?.caption ??
    ""
  ).trim();
}

function senderId(message) {
  return message.key.participant ?? message.key.remoteJid ?? "unknown";
}

function parseArithmetic(input) {
  const source = input.replace(/\s+/g, "");
  if (!source || source.length > 80) throw new Error("Enter a short arithmetic expression.");
  const tokens = source.match(/(?:\d+(?:\.\d+)?|\.\d+|[()+\-*/%^])/g) ?? [];
  if (tokens.join("") !== source) throw new Error("Only numbers and + - * / % ^ parentheses are supported.");

  let index = 0;
  const peek = () => tokens[index];
  const take = () => tokens[index++];

  function primary() {
    if (peek() === "+") { take(); return primary(); }
    if (peek() === "-") { take(); return -primary(); }
    if (peek() === "(") {
      take();
      const value = expression();
      if (take() !== ")") throw new Error("Missing closing parenthesis.");
      return value;
    }
    const token = take();
    if (!token || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(token)) {
      throw new Error("Invalid expression.");
    }
    return Number(token);
  }

  function power() {
    let value = primary();
    if (peek() === "^") {
      take();
      value **= power();
    }
    return value;
  }

  function term() {
    let value = power();
    while (["*", "/", "%"].includes(peek())) {
      const operator = take();
      const right = power();
      if ((operator === "/" || operator === "%") && right === 0) {
        throw new Error("Division by zero is not allowed.");
      }
      if (operator === "*") value *= right;
      if (operator === "/") value /= right;
      if (operator === "%") value %= right;
    }
    return value;
  }

  function expression() {
    let value = term();
    while (peek() === "+" || peek() === "-") {
      const operator = take();
      const right = term();
      value = operator === "+" ? value + right : value - right;
    }
    return value;
  }

  const result = expression();
  if (index !== tokens.length || !Number.isFinite(result) || Math.abs(result) > 1e15) {
    throw new Error("That expression is invalid or too large.");
  }
  return Number(result.toPrecision(12)).toString();
}

export function createCommandHandler(bot) {
  return async function handleMessage(message) {
    const text = readText(message);
    const prefix = process.env.BOT_PREFIX || "!";
    if (!text.startsWith(prefix)) return;

    const jid = message.key.remoteJid;
    if (!jid || jid === "status@broadcast" || message.key.fromMe) return;

    const sender = senderId(message);
    if (!bot.allowCommand(sender)) return;

    const [rawCommand, ...args] = text.slice(prefix.length).trim().split(/\s+/);
    const command = (rawCommand ?? "").toLowerCase();
    const argumentText = args.join(" ");
    const isGroup = jid.endsWith("@g.us");

    const reply = async (body) => bot.sendText(jid, body, {
      quoted: message,
      ...(isGroup ? { mentions: [] } : {}),
    });

    if (!command) return;

    if (command === "menu" || command === "help") {
      return reply([
        "╭── *PHANTOM MDBOT* ──╮",
        "│ !menu  — command list",
        "│ !ping  — connection test",
        "│ !time  — current server time",
        "│ !calc  — safe calculator",
        "│ !ai    — AI assistant (optional key)",
        "│ !about — bot information",
        isGroup ? "│ !groupinfo — group details" : null,
        isGroup ? "│ !antilink on/off — group admin only" : null,
        isGroup ? "│ !welcome on/off — group admin only" : null,
        "╰────────────────────╯",
        "",
        "Replies only to commands you send. No bulk messaging.",
      ].filter(Boolean).join("\n"));
    }

    if (command === "ping") return reply("Pong. PHANTOM MDBOT is online. ⚡");
    if (command === "time") return reply(`Server time: ${new Date().toLocaleString("en-GB", { timeZone: "Africa/Lagos" })} (WAT)`);
    if (command === "about") return reply("PHANTOM MDBOT — Made by Phantom. A QR-linked, owner-controlled WhatsApp Web bot.");
    if (command === "calc") {
      try {
        if (!argumentText) return reply(`Usage: ${prefix}calc 12*(4+3)`);
        return reply(`🧮 ${argumentText} = ${parseArithmetic(argumentText)}`);
      } catch (error) {
        return reply(`Calculator: ${error.message}`);
      }
    }

    if (command === "ai") {
      if (!argumentText) return reply(`Usage: ${prefix}ai explain photosynthesis`);
      const key = process.env.GEMINI_API_KEY;
      const model = process.env.GEMINI_MODEL;
      if (!key || !model) return reply("AI is not configured yet. The owner needs to add GEMINI_API_KEY and GEMINI_MODEL in the hosting environment.");
      if (argumentText.length > 1800) return reply("Please keep AI prompts under 1,800 characters.");
      try {
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": key },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: argumentText }] }],
              generationConfig: { maxOutputTokens: 500, temperature: 0.7 },
            }),
            signal: AbortSignal.timeout(25000),
          },
        );
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          const messageText = payload?.error?.message ?? `Gemini returned HTTP ${response.status}`;
          return reply(`AI request failed: ${messageText.slice(0, 180)}`);
        }
        const answer = payload?.candidates?.[0]?.content?.parts
          ?.map((part) => part.text ?? "")
          .join("")
          .trim();
        return reply(answer ? answer.slice(0, 3500) : "The AI returned an empty answer.");
      } catch (error) {
        return reply(`AI unavailable: ${error.message.slice(0, 150)}`);
      }
    }

    if (command === "groupinfo" && isGroup) {
      try {
        const metadata = await bot.getGroupMetadata(jid);
        const admins = metadata.participants.filter((item) => item.admin).length;
        return reply([
          `*Group:* ${metadata.subject ?? "Unknown"}`,
          `*Members:* ${metadata.participants.length}`,
          `*Admins:* ${admins}`,
          `*Group ID:* ${jid}`,
        ].join("\n"));
      } catch {
        return reply("I couldn't read this group's details.");
      }
    }

    if ((command === "antilink" || command === "welcome") && isGroup) {
      const setting = command === "antilink" ? "antiLink" : "welcome";
      const value = args[0]?.toLowerCase();
      if (!["on", "off"].includes(value)) {
        const current = await bot.getChatSetting(jid, setting);
        return reply(`${setting}: ${current ? "ON" : "OFF"}\nUsage: ${prefix}${command} on/off`);
      }

      const allowed = await bot.isGroupAdmin(jid, sender);
      if (!allowed) return reply("Only a group admin can change this setting.");
      await bot.setChatSetting(jid, setting, value === "on");
      return reply(`${setting} is now *${value.toUpperCase()}* for this group.`);
    }

    if (command === "owner") {
      const owner = (process.env.OWNER_NUMBER ?? "").replace(/\D/g, "");
      if (!owner) return reply("The owner contact has not been configured.");
      return reply(`Owner contact: +${owner}`);
    }

    return reply(`Unknown command. Send ${prefix}menu to see available commands.`);
  };
}

export function extractMessageText(message) {
  return readText(message);
}

export function containsLink(text) {
  return URL_PATTERN.test(text);
}

export { parseArithmetic };
