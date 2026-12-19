export const config = { maxDuration: 30 };

import { handleWebBotChat, handleWebBotStatus } from './_groq-bot.js';

export default async function handler(req, res) {
  if (req.method === 'GET') {
    return handleWebBotStatus(req, res);
  }
  return handleWebBotChat(req, res);
}
