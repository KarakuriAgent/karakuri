// 強制終了される karakuri の役
import { MxcSandbox } from "../../src/sandbox.js";
await new MxcSandbox().start(JSON.parse(process.argv[2]!), () => {});
process.send!("started");
setInterval(() => {}, 1000);
