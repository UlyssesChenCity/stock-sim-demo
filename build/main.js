// 启动自愈：
// 1) 某些工具链/CI 会设置 ELECTRON_RUN_AS_NODE=1，Electron 会以纯 Node 身份启动，
//    require('electron') 拿不到 app，表现为“双击没反应”。
// 2) 受限账户或安全软件会阻止 Chromium 创建沙箱，进程直接以 STATUS_BREAKPOINT 退出。
//    这个开关必须出现在命令行上（在 main 里 appendSwitch 已经太晚），所以要重新拉起自己。
const { spawn } = require('child_process');

if (process.env.ELECTRON_RUN_AS_NODE) {
  const env0 = Object.assign({}, process.env);
  delete env0.ELECTRON_RUN_AS_NODE;
  const a0 = process.defaultApp ? process.argv.slice(1) : [];
  try {
    spawn(process.execPath, a0, { env: env0, detached: true, stdio: 'ignore' }).unref();
  } catch (e) { /* 忽略 */ }
  process.exit(0);
}

if (!process.env.GUHAI_BOOT) {
  const env1 = Object.assign({}, process.env, { GUHAI_BOOT: '1' });
  const a1 = (process.defaultApp ? process.argv.slice(1) : []).concat(['--no-sandbox']);
  try {
    spawn(process.execPath, a1, { env: env1, detached: true, stdio: 'ignore' }).unref();
    process.exit(0);
  } catch (e) {
    // 起不来就继续走正常流程
  }
}

const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const path = require('path');

function createWindow() {
  const win = new BrowserWindow({
    width: 1600,
    height: 960,
    minWidth: 1200,
    minHeight: 740,
    backgroundColor: '#0d1117',
    autoHideMenuBar: true,
    show: false,
    title: '股海',
    icon: path.join(__dirname, 'app', 'icons', 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'app', 'index.html'));

  win.once('ready-to-show', function () {
    win.show();
  });

  // F11 全屏，F12 开发者工具（出问题时方便看报错）
  win.webContents.on('before-input-event', function (e, input) {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      e.preventDefault();
    } else if (input.key === 'F12') {
      win.webContents.toggleDevTools();
      e.preventDefault();
    }
  });

  win.webContents.setWindowOpenHandler(function (info) {
    if (/^https?:/i.test(info.url)) shell.openExternal(info.url);
    return { action: 'deny' };
  });

  win.webContents.on('render-process-gone', function (e, details) {
    dialog.showErrorBox('股海', '渲染进程异常退出：' + details.reason + '\n请重新打开游戏。');
  });
}

app.whenReady().then(function () {
  createWindow();
  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', function () {
  app.quit();
});
