# MintonMatchMaker Android 앱 프로젝트 (`android-app`)

## 방법 1: 가장 간편한 설치 (PWA — 지금 바로 휴대폰에 설치)
1. 휴대폰 브라우저(Chrome, 삼성 인터넷, 네이버 웨일)에서 앱 주소에 접속합니다.
2. 상단 헤더의 **앱 설치** 버튼을 누르거나 브라우저 메뉴에서 **앱 설치 / 홈 화면에 추가**를 선택합니다.
3. 주소창 없는 독립 Android 앱으로 설치되며, Google 로그인도 외부 브라우저 전환 없이 앱 안에서 바로 완료됩니다.

## 방법 2: Android Studio로 네이티브 APK 빌드
1. [Android Studio](https://developer.android.com/studio)에서 `android-app` 폴더를 엽니다.
2. Gradle 동기화가 완료되면 상단 메뉴에서 **Build > Build Bundle(s) / APK(s) > Build APK(s)** 를 선택합니다.
3. 생성된 `app/build/outputs/apk/debug/app-debug.apk` (또는 서명된 Release APK) 파일을 Android 휴대폰에 설치합니다.

### 포함된 Android 전용 기능
- 다크 스플래시/상태바(`#020617`) 및 전체화면 WebView
- 코트 입장 안내 음성 자동 재생 지원 (`mediaPlaybackRequiresUserGesture = false`)
- `.json` 백업 파일 선택/업로드 및 외부 공유 지원
- `mintonmatchmaker://` 커스텀 스킴 및 HTTPS App Link 인텐트 필터 포함 (`launchMode="singleTask"`)
- 뒤로가기 키 단계적 화면 복귀 및 홈 화면 2회 종료 안내("종료하시려면 다시 누르세요")
