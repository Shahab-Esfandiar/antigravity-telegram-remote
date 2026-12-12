export interface AppConfig {
  botToken: string;
  allowedUserId: number;
  forumChatId: number;
  cdpPort: number;
  desktopPromptDelaySec: number;
  projectsDir: string;
  statePath: string;
}

function parseRequiredInt(raw: string | undefined, name: string): number {
  const value = Number(raw?.trim());
  if (!raw?.trim() || !Number.isSafeInteger(value) || value === 0) {
    throw new Error(`Missing or invalid required integer env var: ${name}`);
  }
  return value;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw?.trim());
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/** Load and validate application configuration from environment variables. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const botToken = env.BOT_TOKEN?.trim();
  if (!botToken) {
    throw new Error('Missing required env var: BOT_TOKEN');
  }

  return {
    botToken,
    allowedUserId: parseRequiredInt(env.ALLOWED_USER_ID, 'ALLOWED_USER_ID'),
    forumChatId: parseRequiredInt(env.FORUM_CHAT_ID, 'FORUM_CHAT_ID'),
    cdpPort: parsePositiveInt(env.CDP_PORT, 9333),
    desktopPromptDelaySec: parsePositiveInt(env.DESKTOP_PROMPT_DELAY_SEC, 10),
    projectsDir: env.PROJECTS_DIR?.trim() || process.cwd(),
    statePath: env.STATE_PATH?.trim() || 'data/state.json',
  };
}
