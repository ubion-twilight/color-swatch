# Color Swatch

바탕화면에 띄워 두고 쓰는 컬러 스와치 데스크탑 위젯입니다. (Electron, Windows 포터블 앱)

## 기능

- 컬러 피커 / HEX 직접 입력, 큰 스와치에 HEX·RGB 표시
- HEX 코드 더블클릭으로 복사
- 프로젝트별 컬러 칩 관리 (추가, 이름 변경, 삭제)
- 컬러 칩 이름 지정, 한 번에 5개씩 가로 배열
- 고정 / 고정 해제 버튼 (항상 위에 표시)
- 창 위치, 크기, 고정 상태 기억
- 칩 데이터 내보내기 / 가져오기 (JSON)

## 폴더 구조

```
Color_Swatch/
├─ app/
│  ├─ index.html     화면 (UI와 로직 전부)
│  ├─ main.js        Electron 메인 프로세스
│  ├─ preload.js     렌더러와 메인 연결
│  ├─ icons/         앱 아이콘 (color-swatch.ico)
│  ├─ package.json
│  ├─ build.bat      빌드 스크립트
│  └─ dist/          빌드 결과 (Git 제외)
├─ .gitignore
└─ README.md
```

`app/index.html`이 유일한 화면 소스입니다. 브라우저용 단독 HTML은 더 이상 관리하지 않습니다.

## 빌드 방법

1. [Node.js](https://nodejs.org) LTS 설치
2. 실행 중인 Color Swatch 앱 종료
3. `app\build.bat` 더블클릭 (인터넷 연결 필요, 몇 분 소요)
4. `DONE: dist\ColorSwatch.exe`가 나오면 `app\dist\ColorSwatch.exe` 실행

소스를 수정한 뒤에는 앱을 종료하고 다시 빌드해야 `.exe`에 반영됩니다.

개발 중 바로 실행하려면 `app` 폴더에서 `npm install` 후 `npm start`를 사용합니다.

## 칩 데이터 백업 / 복원

칩 데이터는 앱 내부 저장소에 보관됩니다.

- 백업: 앱 맨 아래 **내보내기** → `color-swatch-backup.json` 저장
- 복원: **가져오기**를 누르고, 덮어쓰기 확인 문구가 뜨면 한 번 더 눌러 파일 선택

## 이름 규칙

| 대상 | 이름 |
|---|---|
| 프로젝트 폴더 | `Color_Swatch` |
| Git 저장소 / 패키지명 | `color-swatch` |
| 앱 표시 이름 | `Color Swatch` |
| 실행 파일 | `ColorSwatch.exe` |
| 앱 ID | `local.colorswatch.widget` |

## 배포

`.exe`는 저장소에 커밋하지 않고 GitHub Releases에 올립니다.
서명하지 않은 앱이라 처음 실행할 때 Windows 보안 경고가 나올 수 있습니다.
