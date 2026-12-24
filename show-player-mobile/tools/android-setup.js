#!/usr/bin/env node
// After `npx cap add android` (CI makes the Android project fresh each build): adds the SI Dance Files plugin
// (native/android/SIDanceFolderPlugin.java, a copy of the studio kit's) and registers it in MainActivity.
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const cfg = require(path.join(root, 'capacitor.config.json'));
const java = path.join(root, 'android', 'app', 'src', 'main', 'java');
const fail = m => { console.error('android-setup: ' + m); process.exit(1); };

const pluginDir = path.join(java, 'com', 'streamingidiot', 'sidance');
fs.mkdirSync(pluginDir, { recursive: true });
fs.copyFileSync(path.join(root, 'native', 'android', 'SIDanceFolderPlugin.java'), path.join(pluginDir, 'SIDanceFolderPlugin.java'));

const main = path.join(java, ...cfg.appId.split('.'), 'MainActivity.java');
if (!fs.existsSync(main)) fail('no MainActivity at ' + main);
let src = fs.readFileSync(main, 'utf8');
if (!/public class MainActivity extends BridgeActivity \{\s*\}/.test(src)) fail('MainActivity changed shape; update this script:\n' + src);
src = src.replace(/public class MainActivity extends BridgeActivity \{\s*\}/, `import android.os.Bundle;
import com.streamingidiot.sidance.SIDanceFolderPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SIDanceFolderPlugin.class); // SI Dance Files, the folder every studio app shares
        super.onCreate(savedInstanceState);
    }
}`);
fs.writeFileSync(main, src);
console.log('android-setup: SIDanceFolder plugin added and registered');
