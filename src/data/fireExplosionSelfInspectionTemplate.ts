import { SelfInspectionCategory } from "../types";

export const FIRE_EXPLOSION_TEMPLATE_ID = "template_fire_explosion";
export const FIRE_EXPLOSION_TEMPLATE_TITLE = "화재·폭발 예방 자체점검 체크리스트";
export const FIRE_EXPLOSION_TEMPLATE_DESC = "화재 및 폭발 사고를 선제적으로 예방하기 위한 사업장 자체점검 체크리스트입니다. 전기설비, 환경관리, 작업관리, 소방관리, 기계설비 등 5개 핵심 분야의 24개 필수 점검 항목을 포함하고 있습니다.";

export const fireExplosionSelfInspectionCategories: SelfInspectionCategory[] = [
  {
    categoryId: "cat_electric",
    categoryName: "전기설비",
    categoryOrder: 1,
    categoryDescription: "배선반 내부 먼지 청소, 가연물 적치, 과충전 방지, 누전차단기 피복 확인 등",
    questions: [
      {
        questionId: "q_electric_1",
        questionOrder: 1,
        questionText: "배전반, 분전반 내부 분진, 먼지 등을 정기적으로 청소·관리하고 있는가?",
        guidance: "배전반 및 분전반 내부에 축적된 먼지는 전기 아크 및 트래킹 현상에 의한 화재 원인이 되므로, 정기적인 먼지 제거 및 청소 주기를 수립하여 관리해야 합니다.",
        riskLevel: "medium",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_electric_2",
        questionOrder: 2,
        questionText: "배전반, 분전반 주변 가연물 또는 불필요한 자재를 적치하지 않도록 관리하고 있는가?",
        guidance: "배전반 주변에 쌓인 가연물은 스파크 발생 시 즉각 연소 확산의 매개체가 되므로, 배전반 반경 1m 이내에는 상시 자재 적치를 금지해야 합니다.",
        riskLevel: "high",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_electric_3",
        questionOrder: 3,
        questionText: "콘센트, 멀티탭 등 전기사용기기의 정격용량을 준수하고 문어발식 사용을 금지하고 있는가?",
        guidance: "하나의 콘센트나 멀티탭에 여러 대의 전열기구 등을 꽂아 사용하는 문어발식 연결은 허용 전류 초과로 인한 과열 화재의 위험이 높습니다.",
        riskLevel: "high",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_electric_4",
        questionOrder: 4,
        questionText: "B/P 노출 콘센트에 외함이 설치되어 있고 소화패치가 부착되어 있는가?",
        guidance: "노출 콘센트는 외부 충격 및 먼지 침투로부터 보호하기 위해 외함(커버)이 있어야 하며, 화재 발생 시 자동 소화를 돕는 소화패치가 내부 혹은 근접 부착되어 있는지 확인합니다.",
        riskLevel: "medium",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_electric_5",
        questionOrder: 5,
        questionText: "충전기기는 퇴근 시 전원을 제거하거나 타이머를 설치하여 과충전을 방지하고 있는가?",
        guidance: "전동지게차, 무전기, 배터리 충전기 등은 과충전 시 리튬배터리 열폭주 등에 의한 화재 위험이 있으므로 퇴근 전 전원을 분리하거나 전원 타이머콘센트를 적극 활용합니다.",
        riskLevel: "high",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_electric_6",
        questionOrder: 6,
        questionText: "누전차단기 및 차단기, 전선에 외관 이상, 손상, 그을음, 피복 벗겨짐, 변색이 없는가?",
        guidance: "노후 및 충격으로 전선 피복이 손상되거나 그을음이 있는 경우, 즉시 교체해야 합니다. 전열 및 동력 기기 차단기의 정상 작동(테스트 버튼 확인) 여부도 검토합니다.",
        riskLevel: "critical",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      }
    ]
  },
  {
    categoryId: "cat_environment",
    categoryName: "환경관리",
    categoryOrder: 2,
    categoryDescription: "누유 관리, 샌드위치 판넬 인접 가연물 관리, 작업장 내 가연성 물질 지정 장소 보관 등",
    questions: [
      {
        questionId: "q_environment_1",
        questionOrder: 1,
        questionText: "바닥 및 설비의 기름때, 오일류, 누유 상태를 관리하고 있는가?",
        guidance: "바닥에 흘러내린 오일이나 설비 주변의 기름때는 연소 시 화재 속도를 증폭시키며 미끄러짐 사고의 원인도 됩니다. 누유 발생 즉시 흡착포 등으로 제거해야 합니다.",
        riskLevel: "medium",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_environment_2",
        questionOrder: 2,
        questionText: "오일 사용 설비 및 감속기 하부에 누유받이판(트레이) 설치 등 누유 방지조치가 이루어지고 있는가?",
        guidance: "유압유 및 감속기 오일 누출이 잦은 영역에는 강재 또는 합성수지 재질의 드립트레이(누유받이)를 설치하여 바닥 오염 및 인화성 오일 확산을 방지합니다.",
        riskLevel: "medium",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_environment_3",
        questionOrder: 3,
        questionText: "외장재(샌드위치 판넬) 인접 구간의 화기작업 제한 및 가연물 관리가 이루어지고 있는가?",
        guidance: "우레탄/스티로폼 충전재를 사용하는 샌드위치 판넬은 화재 시 불티가 내부로 침투하여 유독가스를 분출하고 소화가 매우 힘든 특징이 있으므로 인접 구간의 화기작업 및 가연물 적치를 엄격히 통제합니다.",
        riskLevel: "critical",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_environment_4",
        questionOrder: 4,
        questionText: "작업장 내 폐자재, 가연물 등이 방치되지 않도록 관리하고 있는가?",
        guidance: "가연성 폐기물(목재 파레트, 비닐 랩, 폐지 등)은 지정된 수거 장소에 분리 배출하여 보관해야 하며, 작업장에 임의 방치되어서는 안 됩니다.",
        riskLevel: "high",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_environment_5",
        questionOrder: 5,
        questionText: "인화성·가연성 물질은 지정된 장소에 보관하고 있는가?",
        guidance: "신나, 페인트, 이형제, 그리스 등 화재 위험 물질은 방폭형 저장 캐비닛이나 격리된 안전 보관소 내에 비치해야 하고 보관소에는 경고표지가 부착되어야 합니다.",
        riskLevel: "critical",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      }
    ]
  },
  {
    categoryId: "cat_operation",
    categoryName: "작업관리",
    categoryOrder: 3,
    categoryDescription: "화기작업 허가서, 화재감시자 배치, 불티비산 방지, 지정 장소 흡연 관리 등",
    questions: [
      {
        questionId: "q_operation_1",
        questionOrder: 1,
        questionText: "용접·용단 등 화기작업 시 작업허가서를 작성하고 작업 전 안전조치를 확인(화재위험요인)하고 있는가?",
        guidance: "화기작업 전 승인권자(안전담당자 또는 관리감독자)의 사전 점검을 거쳐 화기작업허가서를 정식 발행한 뒤 서명한 서류를 현장에 부착하여 작업해야 합니다.",
        riskLevel: "critical",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_operation_2",
        questionOrder: 2,
        questionText: "화기작업 시 화재감시자를 지정하고 작업 중 감시활동을 실시하고 있는가?",
        guidance: "용접/용단 작업반경 내 가연물이 존재하거나 불티 비산 우려가 있는 경우, 전담 화재감시자를 배치하여 즉각 소화가 가능한 소화장비를 휴대한 상태로 감시 활동을 실시해야 합니다.",
        riskLevel: "critical",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_operation_3",
        questionOrder: 3,
        questionText: "작업 전 주변 인화성·가연성 물질 제거 및 불티 비산방지 조치가 이루어지고 있는가?",
        guidance: "화기작업 반경 10m 이내의 가연물은 완전히 제거하거나 방화 천막 등으로 완벽하게 격리해야 하며, 배수로, 바닥 틈새 등 불티가 유입될 수 있는 개구부는 안전하게 차단합니다.",
        riskLevel: "high",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_operation_4",
        questionOrder: 4,
        questionText: "불티방지포, 불티방지막 등 화재확산 방지용품이 구비되어 있는가?",
        guidance: "화기작업 중에는 고온의 불티 비산을 차단하기 위하여 불티방지포(방화포)를 반드시 작업 하부 및 비산 방향에 올바르게 차단/설치해 두어야 합니다.",
        riskLevel: "high",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_operation_5",
        questionOrder: 5,
        questionText: "작업 종료 후 잔불, 잔열, 불티 비산 여부를 확인하고 있는가?",
        guidance: "화기작업이 끝난 후 최소 30분 이상 작업장 및 불티 비산 주변 구역에 잔불이나 훈소 현상이 없는지 모니터링하여 확인한 다음 정식 승인 종료를 보고합니다.",
        riskLevel: "high",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_operation_6",
        questionOrder: 6,
        questionText: "지정된 장소 외 흡연을 금지하고, 인화물질 보관장소 및 자가주유소 주변에서 흡연과 화기 취급을 금지하고 있는가?",
        guidance: "공장 전역에서 비지정 장소 흡연을 강력 통제하고, 유류 보관창고, 자가주유소, 화학물질 저장소 주변 등 폭발 위험 지구에는 '금연/화기엄금' 표지를 필수 부착하고 철저히 예방 관리합니다.",
        riskLevel: "critical",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_operation_7",
        questionOrder: 7,
        questionText: "흡연장소에 소화기 등 소화설비를 비치하고 있는가?",
        guidance: "지정된 실외 흡연 구역에는 꽁초 수거용 물통(또는 전용 수거함)과 즉시 사용 가능한 소화기를 반드시 비치하여 관리해야 합니다.",
        riskLevel: "medium",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      }
    ]
  },
  {
    categoryId: "cat_fire_fighting",
    categoryName: "소방관리",
    categoryOrder: 4,
    categoryDescription: "소화기 비치 및 점검, 비상 비상대응 연락체계 및 대피 요령 숙지",
    questions: [
      {
        questionId: "q_fire_fighting_1",
        questionOrder: 1,
        questionText: "소화기 비치 및 점검상태가 적정한가?",
        guidance: "공장 곳곳에 소화기를 눈에 띄게 비치하고, 압력 게이지가 녹색 정상 범위를 가리키는지, 외관 변형이나 내용연수 초과는 없는지 월 1회 이상 정기 점검표에 기록하며 검수합니다.",
        riskLevel: "high",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_fire_fighting_2",
        questionOrder: 2,
        questionText: "화재 발생 시 초기 대응체계 및 비상연락체계를 숙지하고 있는가?",
        guidance: "비상시 소화전/소화기 작동 주체, 소방서 및 사내 주요 부서 신고자 등 비상 대응 행동 요령 및 조직 연락 카드가 최신화되어 전 직원에 전파·게시되어 있는지 검토합니다.",
        riskLevel: "medium",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_fire_fighting_3",
        questionOrder: 3,
        questionText: "화재 발생 시 대피장소를 지정하고 근로자가 이를 숙지하고 있는가?",
        guidance: "피난 안내도가 적소에 부착되어 있고, 비상 대피 장소(안전지대)가 명확히 지정되어 정기 비상 대피 훈련 시 전 직원이 정확한 대피 루트와 최종 목적지를 숙지하고 있는지 점검합니다.",
        riskLevel: "high",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      }
    ]
  },
  {
    categoryId: "cat_machine",
    categoryName: "기계설비",
    categoryOrder: 5,
    categoryDescription: "기계 오작동 소음/탄 냄새 확인, 감속기 등 윤활 관리, 설비 인근 소화장치 보완 등",
    questions: [
      {
        questionId: "q_machine_1",
        questionOrder: 1,
        questionText: "기계설비의 이상 소음, 타는 냄새, 연기 등 이상 징후는 없는가?",
        guidance: "모터, 감속기, 컨베이어 구동부 등 기계 회전체나 전기 결선부에서 이상 고열, 이상 마찰음, 탄 냄새, 연기가 발생하는지 일상 점검을 통해 철저히 체크합니다.",
        riskLevel: "high",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_machine_2",
        questionOrder: 2,
        questionText: "기계설비의 윤활상태 및 오일류 관리상태가 적정한가?",
        guidance: "기계 습동부 및 고속 베어링에 구리스/윤활유가 부족하면 기계적 고착 및 마찰열 급상승에 의하여 화재로 직결될 수 있으므로 지정 주기에 따른 주유 및 윤활 체크가 필수적입니다.",
        riskLevel: "medium",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      },
      {
        questionId: "q_machine_3",
        questionOrder: 3,
        questionText: "설비 주변에 소화기 및 자동소화장치가 설치되어 있는가?",
        guidance: "주요 가동 모터룸, 배전 캐비닛 밀집 구역 등 밀폐되거나 상시 인력이 머물지 않는 화재 위험 장치 주변에는 수동식 소화기 외에 자동확산소화장치 등 자동 소화 인프라를 보완 비치합니다.",
        riskLevel: "high",
        answerType: "normal_deficient_na",
        required: true,
        photoRequiredWhenDeficient: true,
        actionRequiredWhenDeficient: true,
        naReasonRequired: true,
        weight: 1,
        useYn: true
      }
    ]
  }
];
