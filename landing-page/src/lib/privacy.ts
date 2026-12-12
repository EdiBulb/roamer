// The privacy policy, in both languages. Keep it in step with what the app actually does:
// mobile-app/CLAUDE.md lists every outside service the app talks to.
export const PRIVACY_UPDATED = "2026-12-12";

interface Section {
  title: string;
  paragraphs?: string[];
  items?: { name: string; body: string }[];
}

export const privacy: Record<"en" | "ko", { title: string; updated: string; intro: string; sections: Section[]; contact: string }> = {
  en: {
    title: "Privacy",
    updated: "Last updated",
    intro: "Roamer has no accounts and no server. Your runs, areas and locations stay on your phone. This page explains the few things that leave your phone.",
    sections: [
      {
        title: "What stays on your phone",
        paragraphs: [
          "Your runs (route, distance, time), your areas, your settings, and the GPS log of each run. The GPS log helps us check accuracy. It's only shared if you export it yourself.",
          "If Android backup is on, Android may copy this data to your Google account. This is a Google service in your own account.",
        ],
      },
      {
        title: "What leaves your phone",
        items: [
          {
            name: "Mapbox (maps)",
            body: "Your phone downloads map images for the place on screen. Mapbox also draws run thumbnails and share cards, so it receives that run's route. When you search for a place, Mapbox receives your search and the map position. Mapbox's privacy policy applies.",
          },
          {
            name: "OpenStreetMap (street data)",
            body: "When you create or update an area, its outline is sent to OpenStreetMap servers. They send back the streets inside it.",
          },
          {
            name: "Sentry (crash reports)",
            body: "If the app crashes or a run stops early, a report is sent so we can fix it. It includes the error, app version, phone model and Android version. It never includes your location, routes or names.",
          },
          {
            name: "Google Fonts",
            body: "A few screens load their fonts from Google.",
          },
        ],
      },
      {
        title: "Location",
        paragraphs: [
          "Roamer uses your location only while you use the app. During a run, it keeps recording with the screen off and shows a notification. It never asks for location all the time.",
        ],
      },
      {
        title: "This website",
        paragraphs: [
          "If you sign up for iPhone news, we save your email and name (if given) in Notion. We use them only to tell you about the iPhone version. Ask us and we'll delete them.",
          "Vercel hosts this site and GitHub hosts the app file. Both keep standard server logs.",
        ],
      },
      {
        title: "Deleting your data",
        paragraphs: [
          "Delete runs or areas in the app, or uninstall Roamer to remove everything. We don't keep a copy. Sentry deletes crash reports automatically after a while.",
        ],
      },
    ],
    contact: "Questions, or want your data deleted? Email",
  },
  ko: {
    title: "개인정보 처리방침",
    updated: "마지막 수정",
    intro: "Roamer에는 계정도 서버도 없어요. 기록, 영역, 위치는 모두 내 폰에 저장돼요. 이 페이지는 폰 밖으로 나가는 몇 가지를 설명해요.",
    sections: [
      {
        title: "내 폰에만 저장되는 것",
        paragraphs: [
          "달리기 기록(경로, 거리, 시간), 영역, 설정, 달리기마다의 GPS 기록이에요. GPS 기록은 정확도를 확인하는 데 써요. 직접 내보내지 않으면 공유되지 않아요.",
          "안드로이드 백업이 켜져 있으면, 안드로이드가 이 데이터를 내 구글 계정에 복사할 수 있어요. 이는 내 계정의 구글 서비스예요.",
        ],
      },
      {
        title: "폰 밖으로 나가는 것",
        items: [
          {
            name: "Mapbox (지도)",
            body: "화면에 보이는 곳의 지도 이미지를 받아요. 기록 썸네일과 공유 카드도 Mapbox가 그려서, 그 달리기의 경로가 Mapbox로 가요. 장소를 검색하면 검색어와 지도 위치가 Mapbox로 가요. Mapbox의 개인정보 처리방침이 적용돼요.",
          },
          {
            name: "오픈스트리트맵 (길 정보)",
            body: "영역을 만들거나 길 정보를 새로 받을 때, 영역의 경계가 오픈스트리트맵 서버로 가요. 서버는 그 안의 길을 보내 줘요.",
          },
          {
            name: "Sentry (오류 보고)",
            body: "앱이 멈추거나 기록이 끊기면, 고치기 위해 보고가 가요. 오류 내용, 앱 버전, 폰 모델, 안드로이드 버전이 들어가요. 위치, 경로, 이름은 절대 들어가지 않아요.",
          },
          {
            name: "구글 폰트",
            body: "몇몇 화면은 글꼴을 구글에서 받아요.",
          },
        ],
      },
      {
        title: "위치",
        paragraphs: [
          "Roamer는 앱을 쓰는 동안에만 위치를 사용해요. 달리는 중에는 화면이 꺼져도 기록하고, 그동안 알림을 띄워요. “항상 허용” 권한은 요청하지 않아요.",
        ],
      },
      {
        title: "이 웹사이트",
        paragraphs: [
          "아이폰 알림을 신청하면 이메일과 이름(입력한 경우)이 Notion에 저장돼요. 아이폰 출시 소식을 알릴 때만 써요. 요청하면 지워 드려요.",
          "이 사이트는 Vercel이, 앱 파일은 GitHub가 제공해요. 두 곳 모두 일반적인 서버 기록을 남겨요.",
        ],
      },
      {
        title: "데이터 지우기",
        paragraphs: [
          "앱에서 기록이나 영역을 지우거나, 앱을 삭제하면 모두 지워져요. 저희는 사본을 갖고 있지 않아요. 오류 보고는 일정 기간 뒤 Sentry에서 자동으로 지워져요.",
        ],
      },
    ],
    contact: "궁금한 점이 있거나 데이터 삭제를 원하면 이메일을 보내 주세요:",
  },
};
