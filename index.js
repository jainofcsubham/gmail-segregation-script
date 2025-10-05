// Install: npm install googleapis @langchain/ollama @langchain/core
// Add "type": "module" to package.json

import { google } from "googleapis";
import { authenticate } from "@google-cloud/local-auth";
import { Ollama } from "@langchain/ollama";
import path from "path";
import fs from "fs";
import yargs from "yargs/yargs";
import { hideBin } from "yargs/helpers";
import readline from "readline";
import { config } from "./config.js";
import fetch from "node-fetch";

// Categories for email classification
const CATEGORIES = {
  PROMOTIONAL: "Promotional",
  OTP: "OTP/Verification",
  NEWSLETTER: "Newsletter",
  SOCIAL: "Social Media",
  IMPORTANT: "Important",
  SPAM: "Spam",
  RECEIPTS: "Receipts/Orders",
  UPDATES: "Updates/Notifications",
  FINANCE: "Finance Alerts",
  JOB_OPPORTUNITY: "Job Opportunity",
};

const INVALID_CATEGORIES = {};
const STORE_PATH = path.join(process.cwd(), "store.json");
const CREDENTIALS_PATH = path.join(process.cwd(), "credentials.json");
const TOKEN_PATH = path.join(process.cwd(), "token.json");

const SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.labels",
];

class GmailCleaner {
  constructor() {
    this.gmail = null;
    this.llm = null;
    this.processedCount = 0;
    this.categoryCounts = {};
    this.labelMap = new Map();
    this.auth = null;
    this.emailReadFrom = null;
    this.emailReadTo = null;
  }

  async verifyLLM() {
    console.log(
      `Verifying LLM model "${config.model}" at ${config.baseUrl}...`
    );

    try {
      // Step 1: Check if Ollama server is reachable
      const healthRes = await fetch(`${config.baseUrl}/api/tags`, {
        timeout: 3000,
      });
      if (!healthRes.ok) {
        throw new Error(
          `Ollama server responded with status ${healthRes.status}: ${healthRes.statusText}`
        );
      }

      // Step 2: Verify if model is present locally
      const data = await healthRes.json();
      const availableModels = data.models.map((m) => m.name);

      if (!availableModels.includes(config.model)) {
        throw new Error(
          `The specified LLM model "${config.model}" was not found locally. Please pull it using: ollama pull ${config.model}`
        );
      }

      // Step 3: Make a lightweight test call with timeout protection
      const result = await Promise.race([
        this.llm.invoke("ping"),
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error("Model invocation timed out")),
            20000
          )
        ),
      ]);

      console.log("✓ LLM model verified and ready.");
      return true;
    } catch (error) {
      if (error.code === "ECONNREFUSED") {
        throw new Error(
          `Could not connect to Ollama at "${config.baseUrl}". Please ensure Ollama is running.`
        );
      }

      throw new Error(
        `❌ Failed to verify LLM model "${config.model}": ${error.message}`
      );
    }
  }

  async initialize() {
    this.llm = new Ollama({
      baseUrl: config.baseUrl,
      model: config.model,
      temperature: 0.2, // stable, deterministic
    });
    await this.verifyLLM();
    const storeDetails = JSON.parse(fs.readFileSync(STORE_PATH));
    this.emailReadFrom = storeDetails.emailReadFrom
      ? Number(storeDetails.emailReadFrom)
      : null;
    this.emailReadTo = storeDetails.emailReadTo
      ? Number(storeDetails.emailReadTo)
      : null;
    let auth;
    if (!fs.existsSync(TOKEN_PATH)) {
      auth = await authenticate({
        keyfilePath: CREDENTIALS_PATH,
        scopes: SCOPES,
      });
      fs.writeFileSync(TOKEN_PATH, JSON.stringify(auth.credentials));
      console.log("✓ Token stored at", TOKEN_PATH);
    }
    const credentials = JSON.parse(fs.readFileSync(CREDENTIALS_PATH));
    const token = JSON.parse(fs.readFileSync(TOKEN_PATH));
    const { client_secret, client_id, redirect_uris } = credentials.installed;
    auth = new google.auth.OAuth2(client_id, client_secret, redirect_uris[0]);
    auth.setCredentials(token);
    google.options({ auth });
    this.gmail = google.gmail({ version: "v1", auth });
    console.log("✓ Gmail authenticated successfully");
  }

  async createLabelsIfNeeded() {
    console.log("\nCreating labels...");
    const { data } = await this.gmail.users.labels.list({ userId: "me" });
    const existingLabels = data.labels.map((l) => l.name);
    for (const category of Object.values(CATEGORIES)) {
      const labelName = `AutoSort/${category}`;
      if (!existingLabels.includes(labelName)) {
        await this.gmail.users.labels.create({
          userId: "me",
          requestBody: {
            name: labelName,
            labelListVisibility: "labelShow",
            messageListVisibility: "show",
          },
        });
        console.log(`✓ Created label: ${labelName}`);
      }
    }
  }

  async loadLabels() {
    console.log("\nLoading labels...");
    const { data } = await this.gmail.users.labels.list({
      userId: "me",
      auth: this.auth,
    });
    for (const label of data.labels) {
      this.labelMap.set(label.name, label.id);
    }
    console.log(`✓ Loaded ${this.labelMap.size} labels.`);
  }

  // Accepts options with beforeDate and afterDate, only 1 can be provided.
  async getEmails(maxResults = 100, options = {}) {
    const { beforeDate = null, afterDate = null } = options;
    let query = "";
    if (beforeDate) {
      console.log("beforeDate", beforeDate);
      query = `before:${beforeDate / 1000}`;
    } else if (afterDate) {
      console.log("afterDate", afterDate);
      query = `after:${afterDate / 1000}`;
    }
    console.log(`\nFetching up to ${maxResults} emails...`);
    const response = await this.gmail.users.messages.list({
      userId: "me",
      q: query,
      maxResults,
    });

    return {
      messages: response.data.messages || [],
      nextPageToken: response.data.nextPageToken,
    };
  }

  async getEmailDetails(messageId) {
    const response = await this.gmail.users.messages.get({
      userId: "me",
      id: messageId,
      format: "full",
    });
    const headers = response.data.payload.headers;
    const subject =
      headers.find((h) => h.name === "Subject")?.value || "No Subject";
    const from = headers.find((h) => h.name === "From")?.value || "Unknown";

    // Extract body
    let body = "";
    if (response.data.payload.body.data) {
      body = Buffer.from(response.data.payload.body.data, "base64").toString(
        "utf-8"
      );
    } else if (response.data.payload.parts) {
      const textPart = response.data.payload.parts.find(
        (part) => part.mimeType === "text/plain"
      );
      if (textPart?.body.data) {
        body = Buffer.from(textPart.body.data, "base64").toString("utf-8");
      }
    }

    // Limit body length for LLM
    body = body.substring(0, 1000);

    return {
      subject,
      from,
      body,
      messageId,
      internalDate: response.data.internalDate,
    };
  }

  async categorizeEmail(email) {
    const prompt = `You are an email categorization assistant. Analyze the following email and categorize it into ONE of these categories:

Categories:
- Promotional: Marketing emails, sales, offers, advertisements
- OTP/Verification: One-time passwords, verification codes, security alerts
- Newsletter: Regular newsletters, subscriptions, periodic updates
- Social Media: Notifications from social platforms
- Important: Work emails, personal correspondence, bills, legal documents
- Spam: Unwanted or suspicious emails
- Receipts/Orders: Purchase confirmations, shipping updates, invoices
- Finance Alerts: Financial updates, account statements, credits, debits, payments
- Updates/Notifications: System notifications, app updates, general updates
- Job Opportunity: Job postings, career opportunities

Email Details:
From: ${email.from}
Subject: ${email.subject}
Body Preview: ${email.body}

Respond with ONLY the category name, nothing else.`;

    try {
      const response = await this.llm.invoke(prompt);
      const category = response.trim();

      const validCategories = Object.values(CATEGORIES);
      if (validCategories.includes(category)) {
        return category;
      }

      INVALID_CATEGORIES[category] = (INVALID_CATEGORIES[category] || 0) + 1;
      console.warn(`Invalid category "${category}", defaulting to Updates`);
      return "Invalid";
    } catch (error) {
      console.error("Error categorizing email:", error.message);
      return CATEGORIES.UPDATES;
    }
  }

  async applyLabel(messageId, category) {
    const labelName = `AutoSort/${category}`;
    const labelId = this.labelMap.get(labelName);

    if (labelId) {
      await this.gmail.users.messages.modify({
        userId: "me",
        id: messageId,
        requestBody: {
          addLabelIds: [labelId],
        },
      });
    }
  }

  async processEmails(maxEmails = 50, type) {
    const { messages: emails, nextPageToken } = await this.getEmails(
      maxEmails,
      type === "OLD"
        ? { beforeDate: this.emailReadTo }
        : { afterDate: this.emailReadFrom }
    );
    console.log(`Found ${emails.length} mails emails to process\n`);
    for (let i = 0; i < emails.length; i++) {
      const email = emails[i];
      try {
        const details = await this.getEmailDetails(email.id);

        const internalDate = Number(details.internalDate);
        if (!this.emailReadTo || internalDate < this.emailReadTo) {
          this.emailReadTo = internalDate;
        }
        if (!this.emailReadFrom || internalDate > this.emailReadFrom) {
          this.emailReadFrom = internalDate;
        }
        console.log(
          `[${i + 1}/${emails.length}] Processing: ${details.subject.substring(
            0,
            50
          )}...`
        );
        const category = await this.categorizeEmail(details);
        console.log(
          `Email with Subject "${details.subject}" is categorized to Category: ${category}`
        );
        await this.applyLabel(email.id, category);
        this.categoryCounts[category] =
          (this.categoryCounts[category] || 0) + 1;
        this.processedCount++;
        // Small delay to avoid rate limits
        await new Promise((resolve) => setTimeout(resolve, 500));
      } catch (error) {
        console.error(`  ✗ Error processing email: ${error.message}`);
      }
    }

    console.log({
      emailReadFrom: this.emailReadFrom,
      emailReadTo: this.emailReadTo,
    });
    fs.writeFileSync(
      STORE_PATH,
      JSON.stringify({
        emailReadFrom: this.emailReadFrom,
        emailReadTo: this.emailReadTo,
      })
    );
    console.log("Store Data Updated");
    this.printSummary();
    return emails.length;
  }

  printSummary() {
    console.log("\n" + "=".repeat(50));
    console.log("PROCESSING COMPLETE");
    console.log("=".repeat(50));
    console.log(`Total emails processed: ${this.processedCount}`);
    console.log("\nBreakdown by category:");

    Object.entries(this.categoryCounts)
      .sort((a, b) => b[1] - a[1])
      .forEach(([category, count]) => {
        console.log(`  ${category}: ${count}`);
      });
  }
}

function askQuestion(query) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) =>
    rl.question(query, (ans) => {
      rl.close();
      resolve(ans);
    })
  );
}

async function main() {
  const argv = yargs(hideBin(process.argv))
    .option("old-emails", {
      alias: "o",
      type: "boolean",
      description:
        "Run for labelling older emails i.e. after emailReadTo if present in store.json",
      default: false,
    })
    .option("new-emails", {
      alias: "n",
      type: "boolean",
      description:
        "Run for labelling newer emails i.e. till emailReadFrom if present in store.json",
      default: false,
    })
    .help()
    .alias("help", "h").argv;

  console.log("Gmail Email Categorizer with Local LLM");
  console.log("=====================================\n");

  const cleaner = new GmailCleaner();
  const oldEmails = argv["old-emails"];
  const newEmails = argv["new-emails"];
  try {
    await cleaner.initialize();
    await cleaner.createLabelsIfNeeded();
    await cleaner.loadLabels();

    let answer = "";
    let emailsProcessed = 0;
    do {
      if (oldEmails) {
        emailsProcessed = await cleaner.processEmails(100, "OLD");
      }
      if (newEmails) {
        emailsProcessed = await cleaner.processEmails(100, "NEW");
      }
      if (emailsProcessed < 100) {
        break;
      }
      answer = await askQuestion(
        "Labelling of 100 emails done, do you want to label the next 100 emails? (y/n)"
      );
      if (answer.toLowerCase() !== "y") {
        console.log("Thank you.");
        process.exit(0);
      }
    } while (answer.trimEnd().toLowerCase() == "y");
  } catch (error) {
    console.error("Fatal error:", error.message);
    process.exit(1);
  }
}

main();
