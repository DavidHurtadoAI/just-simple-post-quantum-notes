import { ZxcvbnFactory } from '@zxcvbn-ts/core';
import { adjacencyGraphs, dictionary as common } from '@zxcvbn-ts/language-common';
import { dictionary as english, translations } from '@zxcvbn-ts/language-en';
import { dictionary as spanish } from '@zxcvbn-ts/language-es-es';

let estimator: ZxcvbnFactory | undefined;
const strongGuessLog10 = 15;
const levels = [
  { bars: 1, label: 'Weak', tip: 'Use unrelated words and avoid familiar phrases.' },
  { bars: 2, label: 'Fair', tip: 'Add more words chosen independently at random.' },
  { bars: 3, label: 'Strong', tip: 'Use a different passphrase for each note.' },
] as const;

export function estimatePassphraseStrength(passphrase: string) {
  estimator ??= new ZxcvbnFactory({
    dictionary: { ...common, ...english, ...spanish },
    graphs: adjacencyGraphs,
    translations,
    maxLength: 256,
  });
  const { score, feedback, guessesLog10 } = estimator.check(passphrase);
  const level = levels[guessesLog10 >= strongGuessLog10 ? 2 : score >= 2 ? 1 : 0];
  return { ...level, tip: feedback.warning || feedback.suggestions[0] || level.tip };
}
