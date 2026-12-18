import { authorizeAI, generateAITF, AiError, failAI } from './bizrouter.js';

const ocrSchema = {
          type: 'array',
          description: 'A list of extracted safety checklist items.',
          items: {
            type: 'object',
            properties: {
              division: { type: 'string', description: '대분류명' },
              subDivision: { type: 'string', description: '중분류명' },
              detailDivision: { type: 'string', description: '소분류명 (선택성)' },
              question: { type: 'string', description: '세부 평가 항목 핵심내용' },
              criteria: { type: 'string', description: '평가 검토 지침/기준' },
              scoreOptions: {
                type: 'object',
                description: '등급별 점수 배정 기준',
                properties: {
                  우수: { type: 'integer' },
                  보통: { type: 'integer' },
                  미흡: { type: 'integer' }
                },
                required: ['우수', '보통', '미흡']
              }
            },
            required: ['division', 'subDivision', 'question', 'criteria', 'scoreOptions']
          }
        };
const templateSchema = {
          type: 'array',
          description: 'A list of extracted safety categories, each containing checklist questions.',
          items: {
            type: 'object',
            properties: {
              categoryName: { type: 'string', description: '대분류 또는 카테고리 명칭' },
              categoryDescription: { type: 'string', description: '카테고리에 대한 간략한 가이드라인 설명' },
              questions: {
                type: 'array',
                description: '카테고리에 속한 세부 평가문항 목록',
                items: {
                  type: 'object',
                  properties: {
                    questionText: { type: 'string', description: '세부 평가 항목 핵심내용' },
                    guidance: { type: 'string', description: '상세 검토 기준 및 수검 가이드라인' },
                    riskLevel: { type: 'string', enum: ['low', 'medium', 'high', 'critical'], description: '위험 수준 구분' },
                    weight: { type: 'integer', description: '문항 가중치' }
                  },
                  required: ['questionText', 'guidance', 'riskLevel', 'weight']
                }
              }
            },
            required: ['categoryName', 'questions']
          }
        };
function bodyOf(req: any) {
  try { return typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {}; }
  catch { throw new AiError(400, 'INVALID_REQUEST_BODY', '요청 형식이 올바르지 않습니다.'); }
}
function validOCR(x: any) {
  return ['division','subDivision','question','criteria'].every(k => typeof x[k] === 'string')
    && !!x.question.trim() && ['우수','보통','미흡'].every(k => Number.isInteger(x.scoreOptions?.[k]))
    && (x.detailDivision === undefined || typeof x.detailDivision === 'string');
}
function validCategory(x: any) {
  return typeof x.categoryName === 'string' && !!x.categoryName.trim()
    && (x.categoryDescription === undefined || typeof x.categoryDescription === 'string')
    && Array.isArray(x.questions) && x.questions.length > 0 && x.questions.every((q: any) => q && typeof q.questionText === 'string'
      && !!q.questionText.trim() && typeof q.guidance === 'string'
      && ['low','medium','high','critical'].includes(q.riskLevel) && Number.isInteger(q.weight) && q.weight > 0);
}
export async function ocrChecklist(req: any, res: any) {
  try {
    if (req.method !== 'POST') throw new AiError(405, 'METHOD_NOT_ALLOWED', 'POST 요청만 허용됩니다.');
    await authorizeAI(req);
    const { image } = bodyOf(req);
    if (typeof image !== 'string' || !image || (image.startsWith('data:') && !/^data:image\/(jpeg|png|webp|gif);base64,/.test(image))) throw new AiError(400, 'INVALID_FILE', '체크리스트 이미지가 누락되었거나 지원되지 않는 형식입니다.');
    const prompt = `Analyze the provided checklist table in this image. Extract all rows into structured checklist items.
For each row, detect and extract the following:
- division: The main group name (e.g. "안전보건관리체계", "위험요인 파악 및 통제", "기타")
- subDivision: The medium grouping name (e.g. "안전보건계획", "동력전달시설", etc.)
- detailDivision: The optional sub-grouping name (소분류)
- question: The main evaluation checklist target statement/question text
- criteria: The evaluation guidelines, criteria, or instructions referenced (가이드라인)
- scoreOptions: The scores mapped for 우수, 보통, 미흡. Extract the exact numbers if written on the page/table (e.g., Excellent/Normal/Poor scores like 4, 2, 0 or 3, 1, 0 or 5, 3, 1). If not written or not readable, assign default values like 우수: 4, 보통: 2, 미흡: 0.

Ensure the response strictly complies with the requested JSON schema.`;
    const response = await generateAITF({ prompt, system: 'You are an elite workspace safety checklist reader and OCR extractor. Accurately extract Korean characters and score numbers in the table.', file: { value: image, mime: 'image/jpeg' }, schema: ocrSchema });
    const items = JSON.parse(response.text);
    if (!items.every(validOCR)) throw new AiError(502, 'AITF_INVALID_RESPONSE', '추출된 평가문항의 형식이 올바르지 않습니다.');
    return res.status(200).json({ items });
  } catch (error) { return failAI(res, error); }
}
export async function importTemplate(req: any, res: any) {
  try {
    if (req.method !== 'POST') throw new AiError(405, 'METHOD_NOT_ALLOWED', 'POST 요청만 허용됩니다.');
    await authorizeAI(req);
    const { fileData, mimeType, fileName } = bodyOf(req);
    if (!fileData) throw new AiError(400, 'INVALID_FILE', '업로드된 파일 데이터가 누락되었습니다.');
    const prompt = `Analyze the provided document representing a workplace safety checklist. 
Extract all category divisions (대분류/중분류) and their respective evaluation questions (평가 문항) from the document.
Please ensure that you extract ALL checklist items and questions present in the document. Do not summarize or omit.

For each category and question, extract or infer the following:
- categoryName: The name of the category (e.g., "전기설비", "환경관리", "작업관리", "소방관리", "기계설비" or similar)
- categoryDescription: A brief summary or instruction for this category.
- questions: An array of questions belonging to this category. Each question must have:
  - questionText: The exact question or checklist item description in Korean.
  - guidance: The detailed inspection guidelines, criteria, or basis for this question in Korean.
  - riskLevel: The risk rating. Must be one of: "low", "medium", "high", "critical". (If not explicitly specified, assign based on safety importance).
  - weight: A numerical value (usually 1).

Ensure the response strictly complies with the requested JSON schema.`;
    const response = await generateAITF({ prompt, system: 'You are an elite Senior Safety Inspector and workspace audit specialist. Analyze safety checklists and accurately extract structured categories and questions in Korean.', file: { value: fileData, mime: typeof mimeType === 'string' ? mimeType : 'application/pdf', name: typeof fileName === 'string' ? fileName : '' }, schema: templateSchema });
    const categories = JSON.parse(response.text);
    if (!categories.every(validCategory)) throw new AiError(502, 'AITF_INVALID_RESPONSE', '추출된 점검표 문항의 형식이 올바르지 않습니다.');
    return res.status(200).json({ categories });
  } catch (error) { return failAI(res, error); }
}
