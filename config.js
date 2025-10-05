/**
 * @typedef {object} AppConfig
 * @property {string} model - The LLM model to use for processing emails.
 * @property {string} baseUrl - The base URL for the Ollama API.
 */

export const config = {
  model: "mistral:instruct",
  baseUrl: "http://localhost:11434",
};
