// What is said on the example computer: its Jobs, its conversations and their results.
export const ko = {
  'pc': '예시 PC',
  'account.claude': '개인 계정',
  'account.codex': '회사 계정',
  'reply': '이 대화는 예시입니다. PC와 연결하면 PC에 있는 Claude나 Codex가 여기에서 답합니다.',
  'check.test': '테스트',
  'check.types': '타입 검사',

  'ask.title': '상품 화면 새로 꾸미기',
  'ask.about': '상품 화면에서 옵션을 더 쉽게 고를 수 있게 바꿉니다.',
  'ask.task': '옵션 고르는 방식 정하기',
  'ask.question': '모바일에서 옵션을 어떻게 보여 줄까요?',
  'ask.sheet': '아래에서 올라오는 창',
  'ask.inline': '화면 안에 펼치기',
  'ask.both': '둘 다 만들어 비교하기',
  'ask.report': '상품 화면에서 옵션을 고르는 부분을 만들고 테스트를 추가했습니다.',

  'logs.title': '결제 오류 로그 정리',
  'logs.task': '로그를 모아 원인별로 나누기',
  'logs.why': '최근 7일의 결제 오류 로그를 파일로 저장합니다.',
  'logs.me': '최근 결제 오류를 모아서 원인별로 정리해 줘.',
  'logs.ai': '먼저 최근 7일의 로그를 파일로 저장하고, 그다음 원인별로 나누겠습니다.',
  'logs.done': '결제 오류 42건을 원인별로 나눴습니다.\n\n| 원인 | 건수 |\n|---|--:|\n| 카드 한도 초과 | 25 |\n| 응답 시간 초과 | 11 |\n| 잘못된 카드 번호 | 6 |\n\n응답 시간 초과는 모두 지난 화요일 오후에 생겼습니다.',
  'logs.declined': '로그를 저장하지 않았습니다. 이미 있는 오류 목록만 보고 원인을 정리했습니다. 가장 많은 원인은 카드 한도 초과입니다.',

  'run.title': '주문 취소 기능',
  'run.about': '배송을 시작하기 전에는 고객이 직접 주문을 취소할 수 있게 합니다.',
  'run.first': '지금 주문 흐름 정리',
  'run.second': '취소 API 만들기',
  'run.third': '화면에 취소 버튼 넣기',
  'run.report': '주문 상태가 바뀌는 순서를 `docs/orders.md`에 정리했습니다. 취소 기능은 `src/orders/cancel.ts`에 넣으면 됩니다.',
  'cancel.me': '배송을 시작하기 전에는 고객이 직접 주문을 취소할 수 있게 해 줘. 기존 테스트는 그대로 통과해야 해.',
  'cancel.plan': '주문 상태를 먼저 확인하고, 배송 전일 때만 취소하도록 만들겠습니다.',
  'cancel.now': '이미 배송한 주문을 취소하려고 하면 `409`를 돌려줍니다. 지금 테스트를 돌리고 있습니다.',

  'failed.title': '상품 이미지 용량 줄이기',
  'failed.task': 'WebP로 바꾸기',
  'failed.report': '상품 이미지를 WebP로 바꾸는 코드를 넣었습니다. 테스트 2개가 아직 실패합니다. 투명한 PNG와 이미 작은 이미지는 바꾸지 않아야 합니다.',
  'failed.fixed': '투명한 PNG와 이미 작은 이미지는 바꾸지 않도록 고쳤습니다. 테스트 9개가 모두 통과합니다.',
  'failed.one': '투명한 PNG는 그대로 둔다',
  'failed.two': '이미 작은 이미지는 다시 압축하지 않는다',

  'film.title': '상품 소개 영상',
  'film.task': '5초 영상과 표지 만들기',
  'film.report': '5초 영상과 표지 이미지를 만들었습니다. 영상은 해가 뜨는 장면으로 시작하고, 표지는 마지막 장면에서 가져왔습니다.\n\n영상 길이는 `src/video.tsx`의 `seconds`에서 바꿀 수 있습니다.',

  'deploy.title': '배포 순서 정리',
  'deploy.me': '이 저장소의 배포 순서를 정리해 줘.',
  'deploy.ai': '세 단계로 배포합니다.\n\n1. `npm run build`로 빌드합니다.\n2. `npm run package`로 설치 파일을 만듭니다.\n3. `npm run deploy`로 배포합니다.\n\n빌드가 실패해도 다음 단계로 넘어가는 문제가 있습니다. 이 부분도 고칠까요?'
} as const
