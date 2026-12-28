// ─── Quiz Pass Rule ───
// One rule for grading, stored attempts, analytics and the seed: an attempt
// passes when its score (0–1) is at or above the quiz's own passing score.

export function isPassingScore(score: number, passingScore: number): boolean {
  return score >= passingScore;
}
