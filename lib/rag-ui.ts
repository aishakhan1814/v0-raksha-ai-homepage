export interface RagGenerationModeResult {
  status?: string;
  generation_mode?: string;
}

export function formatGenerationModeLabel(
  result?: RagGenerationModeResult | null
): string {
  if (!result) return "BM25 Grounded";
  if (
    result.status === "ABSTAINED_NO_CONTEXT" ||
    result.generation_mode === "ABSTAINED"
  ) {
    return "No Supporting Evidence";
  }
  if (result.generation_mode === "AWS_BEDROCK_GENERATION") {
    return "AWS Bedrock";
  }
  if (result.generation_mode === "LOCAL_GROUNDED_SYNTHESIS") {
    return "Grounded Excerpt";
  }
  return result.generation_mode || "Grounded Excerpt";
}
