import { installSidecar } from '../client/agy/sidecar-config.ts';
import { configDir } from '../client/agy/paths.ts';

await installSidecar(configDir);
console.log('扩展已安装。在 Mac Client 的「连接配置」中打开「允许手机新建和续聊」。');
