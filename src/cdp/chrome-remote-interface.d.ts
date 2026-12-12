declare module 'chrome-remote-interface' {
  export interface CdpTargetInfo {
    id: string;
    type: string;
    title?: string;
    url?: string;
    webSocketDebuggerUrl?: string;
  }

  export interface CdpClient {
    Runtime: {
      enable(): Promise<void>;
      evaluate(params: {
        expression: string;
        awaitPromise?: boolean;
        returnByValue?: boolean;
      }): Promise<{
        result: { value?: unknown };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      }>;
    };
    Page: {
      enable(): Promise<void>;
      captureScreenshot(params: { format: 'png' | 'jpeg' }): Promise<{ data: string }>;
    };
    Input: {
      insertText(params: { text: string }): Promise<void>;
      dispatchKeyEvent(params: {
        type: 'keyDown' | 'keyUp' | 'rawKeyDown' | 'char';
        key?: string;
        code?: string;
        windowsVirtualKeyCode?: number;
      }): Promise<void>;
      dispatchMouseEvent(params: {
        type: 'mousePressed' | 'mouseReleased' | 'mouseMoved';
        x: number;
        y: number;
        button?: 'none' | 'left' | 'middle' | 'right';
        clickCount?: number;
      }): Promise<void>;
    };
    on?(event: string, listener: (...args: unknown[]) => void): void;
    close(): Promise<void>;
  }

  interface CDPStatic {
    (options?: { host?: string; port?: number; target?: string }): Promise<CdpClient>;
    List(options?: { host?: string; port?: number }): Promise<CdpTargetInfo[]>;
    Version(options?: { host?: string; port?: number }): Promise<{ Browser?: string }>;
  }

  const CDP: CDPStatic;
  export default CDP;
}
