import { ScrollViewStyleReset } from 'expo-router/html';
import type { PropsWithChildren } from 'react';

/**
 * Root HTML shell for Expo Router Web.
 * Enforces viewport-fit=cover, 100dvh, zero horizontal body overflow,
 * safe-area helpers, no-scrollbar utility, and iOS no-auto-zoom input sizing.
 */
export default function RootHtml({ children }: PropsWithChildren) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1.0, viewport-fit=cover"
        />
        <title>Smart QR Attendance</title>
        <ScrollViewStyleReset />
        <style
          dangerouslySetInnerHTML={{
            __html: `
              *, *::before, *::after {
                box-sizing: border-box;
              }
              html, body {
                margin: 0;
                padding: 0;
                width: 100%;
                max-width: 100vw;
                min-height: 100dvh;
                overflow-x: hidden;
                -webkit-text-size-adjust: 100%;
                background-color: #F1F5F9;
              }
              #root {
                display: flex;
                flex: 1;
                width: 100%;
                max-width: 100vw;
                min-height: 100dvh;
                overflow-x: hidden;
              }
              .no-scrollbar::-webkit-scrollbar {
                display: none;
              }
              .no-scrollbar {
                -ms-overflow-style: none;
                scrollbar-width: none;
              }
              @media (max-width: 767px) {
                input, select, textarea {
                  font-size: 16px !important;
                }
              }
            `
          }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
