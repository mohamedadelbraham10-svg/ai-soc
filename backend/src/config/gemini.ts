// Mission ASSIST-01 — configuration de l'assistant conversationnel (API Gemini de Google).
//
// Désactivé tant que AI_SOC_GEMINI_API_KEY est absente. La clé n'est lue que par le serveur :
// elle n'est jamais envoyée au navigateur ni écrite dans un journal. Les messages d'erreur citent
// le nom des variables, jamais leurs valeurs.
import { z } from 'zod';

export const geminiEnvironment = {
  AI_SOC_GEMINI_API_KEY: z.string().optional(),
  AI_SOC_GEMINI_MODEL: z.string().optional(),
};

/** Modèle stable, rapide et économique recommandé par Google pour la conversation (décembre 2026). */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export type GeminiConfig = {
  apiKey: string;
  model: string;
};

type Values = {
  AI_SOC_GEMINI_API_KEY?: string | undefined;
  AI_SOC_GEMINI_MODEL?: string | undefined;
};

/** undefined : assistant désactivé. */
export function parseGeminiConfig(values: Values): GeminiConfig | undefined {
  const apiKey = values.AI_SOC_GEMINI_API_KEY?.trim();
  const model = values.AI_SOC_GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  if (!apiKey) {
    if (values.AI_SOC_GEMINI_MODEL?.trim()) throw new Error('AI_SOC_GEMINI_MODEL exige AI_SOC_GEMINI_API_KEY');
    return undefined;
  }
  // Clés Google (« AIza… » ou clés d'autorisation « AQ.… ») : lettres, chiffres, point, tiret,
  // souligné. Un espace ou un guillemet signale une copie incorrecte.
  if (!/^[A-Za-z0-9._-]{20,512}$/.test(apiKey)) {
    throw new Error('AI_SOC_GEMINI_API_KEY a un format invalide (espaces, guillemets ou longueur)');
  }
  // Le nom du modèle entre dans le chemin de l'URL : forme stricte.
  if (!/^[a-z0-9][a-z0-9.-]{2,63}$/.test(model)) {
    throw new Error('AI_SOC_GEMINI_MODEL a un format invalide (exemple : gemini-3.5-flash-lite)');
  }
  return { apiKey, model };
}
