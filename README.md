# Gmail Email Categorizer with Local LLM

This script connects to your Gmail account, reads your emails, and automatically categorizes them using a local Large Language Model (LLM) run via Ollama. It then applies corresponding labels (e.g., `AutoSort/Promotional`) to help you organize your inbox.

## Features

- Fetches and processes either old or new emails.
- Uses a local LLM (like Llama 3, Mistral, etc.) for privacy and cost-effectiveness.
- Easily configurable LLM model and Ollama API endpoint.
- Automatically creates necessary labels in your Gmail account.
- Persists state to avoid re-processing emails.

## Prerequisites

1.  **Node.js**: Make sure you have Node.js installed.
2.  **Ollama**: You need Ollama installed and running to serve the local LLM.
3.  **Google API Credentials**: You need a `credentials.json` file from the Google Cloud Console to access the Gmail API.

## Setup

1.  **Clone the repository and install dependencies:**

    ```bash
    git clone <your-repo-url>
    cd gmail-segregation-script
    npm install
    ```

2.  **Set up Google API Credentials:**

    - Follow the Google API documentation to create OAuth 2.0 credentials.
    - Download the credentials file and save it as `credentials.json` in the root of the project directory.

3.  **Set up Ollama:**

    - Ensure the Ollama application is running.
    - Pull the model you want to use. For example, to use Mistral:
      ```bash
      ollama pull mistral
      ```

4.  **Configure the Script:**

    The script's configuration is managed in the `config.js` file. You can specify which LLM model to use and the Ollama API endpoint.

    ```javascript
    // config.js
    export const config = {
      model: "mistral:instruct", // Change to your desired model, e.g., "llama3"
      baseUrl: "http://localhost:11434",
    };
    ```

    Update the `model` property to match the model you have pulled with Ollama.

## Running the Script

### First-Time Authentication

The first time you run the script, it will open a browser window to ask for your permission to access your Gmail account. After you grant permission, it will create a `token.json` file to store the authorization token for future runs.

### Commands

You can process either new or old emails using command-line flags.

- **Process New Emails:**
  To process emails that have arrived since the last run.

  ```bash
  node index.js -n
  ```

  ```bash
  npm run start:new-emails
  ```

- **Process Old Emails:**
  To process emails from before the last run. The script processes emails in batches of 100 and will ask for confirmation to continue.

  ```bash
  node index.js -o
  ```

  ```bash
  npm run start:old-emails
  ```

## How It Works

- **`store.json`**: This file is created automatically to keep track of the timestamps of the most recently processed new and old emails. This prevents the script from processing the same emails multiple times.
- **Labels**: The script will automatically create labels under `AutoSort/` in your Gmail account (e.g., `AutoSort/Promotional`, `AutoSort/Important`).
- **Categorization**: For each email, it generates a prompt with the subject, sender, and body preview and sends it to the configured Ollama model to get a category.
