import { installSidecar } from '../client/agy/sidecar-config.mjs';
import { configDir } from '../client/agy/store.mjs';

await installSidecar(configDir);
console.log('扩展已安装。在 Mac Client 的「连接配置」中打开「允许手机新建和续聊」。');
