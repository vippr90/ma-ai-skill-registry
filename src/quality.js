const CHECKS = [
  { id: "purpose", weight: 15, label: "Mục tiêu rõ ràng", pattern: /(?:^|\n)\s*(?:#{1,4}\s*)?(?:purpose|objective|goal|mục tiêu|nhiệm vụ)\b/i },
  { id: "triggers", weight: 10, label: "Điều kiện sử dụng", pattern: /(?:^|\n)\s*(?:#{1,4}\s*)?(?:when to use|triggers?|use cases?|khi nào sử dụng|điều kiện sử dụng)\b/i },
  { id: "inputs", weight: 10, label: "Đầu vào và yêu cầu", pattern: /(?:^|\n)\s*(?:#{1,4}\s*)?(?:inputs?|requirements?|prerequisites?|đầu vào|yêu cầu|điều kiện tiên quyết)\b/i },
  { id: "procedure", weight: 15, label: "Quy trình thực hiện", pattern: /(?:^|\n)\s*(?:#{1,4}\s*)?(?:steps?|procedure|workflow|process|các bước|quy trình|cách thực hiện)\b/i },
  { id: "outputs", weight: 10, label: "Đầu ra xác định", pattern: /(?:^|\n)\s*(?:#{1,4}\s*)?(?:outputs?|deliverables?|result format|đầu ra|kết quả|sản phẩm bàn giao)\b/i },
  { id: "constraints", weight: 15, label: "Giới hạn và an toàn", pattern: /(?:^|\n)\s*(?:#{1,4}\s*)?(?:constraints?|limitations?|safety|guardrails?|giới hạn|hạn chế|an toàn|quy tắc bảo vệ)\b/i },
  { id: "failures", weight: 10, label: "Xử lý lỗi và ngoại lệ", pattern: /(?:^|\n)\s*(?:#{1,4}\s*)?(?:errors?|edge cases?|failure handling|troubleshooting|xử lý lỗi|ngoại lệ|sự cố)\b/i },
  { id: "examples", weight: 10, label: "Ví dụ thực tế", pattern: /(?:^|\n)\s*(?:#{1,4}\s*)?(?:examples?|sample|ví dụ|minh họa)\b/i },
  { id: "scope", weight: 5, label: "Phạm vi có giới hạn", pattern: /(?:only|must not|do not|never|chỉ được|không được|không tự ý)/i }
];

/**
 * Advisory quality lint. It does not grant trust or permissions and never executes Skill content.
 * Scores explicit operational guidance, not writing style or model performance.
 */
export function evaluateSkillQuality({ manifest, entryContent } = {}) {
  if (!manifest || typeof manifest !== "object" || typeof entryContent !== "string") {
    throw new TypeError("manifest and UTF-8 entryContent are required");
  }
  const lines = entryContent.split(/\r?\n/);
  const sectionText = pattern => {
    const index = lines.findIndex(line => pattern.test(line));
    if (index < 0) return "";
    const body = [];
    for (let i = index + 1; i < lines.length; i++) {
      if (/^\s*#{1,4}\s+/.test(lines[i])) break;
      body.push(lines[i]);
    }
    return body.join("\n").replace(/[*_>#-]/g, " ").replace(/\s+/g, " ").trim();
  };
  const checks = CHECKS.map(check => {
    let passed;
    if (check.id === "scope") {
      passed = check.pattern.test(entryContent);
    } else {
      const body = sectionText(check.pattern);
      passed = body.length >= 20;
      if (passed && check.id === "procedure") {
        passed = /(?:^|\n)\s*(?:\d+[.)]|[-*])\s+\S/m.test(body);
      }
    }
    return { id: check.id, label: check.label, weight: check.weight, passed };
  });
  const score = checks.reduce((total, check) => total + (check.passed ? check.weight : 0), 0);
  const missing = checks.filter(check => !check.passed);
  const recommendations = missing.map(check => {
    const guidance = {
      purpose: "Nêu rõ Skill giải quyết vấn đề gì và mục tiêu hoàn thành.",
      triggers: "Ghi rõ khi nào nên và không nên kích hoạt Skill.",
      inputs: "Liệt kê dữ liệu đầu vào bắt buộc, tùy chọn và cách xử lý dữ liệu thiếu.",
      procedure: "Viết quy trình theo các bước có thể kiểm tra, tránh chỉ mô tả chung chung.",
      outputs: "Định nghĩa đầu ra, cấu trúc, tiêu chí hoàn thành và cách bàn giao.",
      constraints: "Nêu giới hạn, quyền không được sử dụng và điểm cần xin xác nhận.",
      failures: "Mô tả cách xử lý lỗi, dữ liệu sai, thiếu dữ liệu và tình huống không thể tiếp tục.",
      examples: "Thêm ít nhất một ví dụ đầu vào/đầu ra hoặc tình huống sử dụng.",
      scope: "Đặt ranh giới rõ ràng; cấm tự mở rộng nhiệm vụ hoặc tự cấp quyền."
    };
    return guidance[check.id];
  });
  return Object.freeze({
    schemaVersion: 1,
    engine: "ma-skill-quality-linter/0.2",
    score,
    verdict: score >= 80 ? "strong" : score >= 55 ? "needs-improvement" : "insufficient",
    checks: Object.freeze(checks.map(Object.freeze)),
    recommendations: Object.freeze(recommendations)
  });
}
