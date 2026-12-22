import { Languages } from 'lucide-react';
import { LANGS } from '../lib/say';

/**
 * What somebody wrote in another language, in the reader's own, right under their words (server/ownWords.js). Their
 * words stay as they wrote them. Nothing is drawn when there is nothing to add. `one`: on one line, in a list.
 */
export default function Meaning({ text, lang = 'en', one = false, className = '' }) {
  if (!text) return null;
  return (
    <span className={`mt-1 flex items-start gap-1.5 text-sm text-p2 ${className}`} title="Translated by the app">
      <Languages size={14} className="mt-[3px] shrink-0" aria-hidden />
      <span className={`min-w-0 ${one ? 'truncate' : 'whitespace-pre-wrap'}`} translate="no" dir="auto"><span className="text-mute">{LANGS.find(([id]) => id === lang)?.[1]}: </span>{text}</span>
    </span>
  );
}
