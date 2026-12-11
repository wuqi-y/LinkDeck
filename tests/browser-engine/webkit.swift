// Isolated WebKit engine harness: no listening socket and no access to Safari's data store.
// Input: JSON array [{"name":"case", "origin":"http://s.sites.linkdeck.test:8787", "html":"..."}].
// Each document finishes with window.__testReport({pass:true,...}).
import AppKit
import WebKit
struct Case: Decodable { let name: String; let origin: String; let html: String }
struct Fixture: Decodable { let mime: String; let body: String }
final class Fixtures: NSObject, WKURLSchemeHandler {
  let files:[String:Fixture]
  init(files:[String:Fixture]) {self.files=files}
  func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    let url=urlSchemeTask.request.url!
    guard let f=files[url.absoluteString] else {urlSchemeTask.didFailWithError(NSError(domain:"Fixture",code:404,userInfo:[NSLocalizedDescriptionKey:"Missing fixture \(url)"])); return}
    let response=HTTPURLResponse(url:url,statusCode:200,httpVersion:"HTTP/1.1",headerFields:["Content-Type":f.mime,"Access-Control-Allow-Origin":"*"])!
    urlSchemeTask.didReceive(response)
    urlSchemeTask.didReceive(Data(f.body.utf8))
    urlSchemeTask.didFinish()
  }
  func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}
final class Runner: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
  let identifier=UUID()
  var store:WKWebsiteDataStore?
  let cases: [Case]
  var index=0
  var results=[[String:Any]]()
  var web:WKWebView!
  var window:NSWindow!
  var timer:Timer?
  init(cases:[Case]) { self.cases=cases }
  func start() {
    let config=WKWebViewConfiguration()
    let cleanupURL=URL(fileURLWithPath:CommandLine.arguments.last!)
    let prior=(try? String(contentsOf:cleanupURL,encoding:.utf8)) ?? ""
    try! (prior+identifier.uuidString+"\n").write(to:cleanupURL,atomically:true,encoding:.utf8)
    store=WKWebsiteDataStore(forIdentifier:identifier)
    config.websiteDataStore=store!
    if CommandLine.arguments.count>3 {
      let files=try! JSONDecoder().decode([String:Fixture].self,from:Data(contentsOf:URL(fileURLWithPath:CommandLine.arguments[2])))
      config.setURLSchemeHandler(Fixtures(files:files),forURLScheme:"linkdeck-fixture")
    }
    config.userContentController.add(self,name:"result")
    config.userContentController.addUserScript(WKUserScript(source:"window.__testReport = result => window.webkit.messageHandlers.result.postMessage(JSON.parse(JSON.stringify(result)));",injectionTime:.atDocumentStart,forMainFrameOnly:true))
    web=WKWebView(frame:NSRect(x:0,y:0,width:1000,height:800),configuration:config)
    web.navigationDelegate=self
    window=NSWindow(contentRect:web.frame,styleMask:[.titled],backing:.buffered,defer:false)
    window.contentView=web
    next()
  }
  func next() {
    guard index < cases.count else {
      let data=try! JSONSerialization.data(withJSONObject:results,options:[.sortedKeys])
      print(String(data:data,encoding:.utf8)!)
      web.stopLoading()
      store!.removeData(ofTypes:WKWebsiteDataStore.allWebsiteDataTypes(),modifiedSince:Date.distantPast) { NSApp.terminate(nil) }
      return
    }
    let c=cases[index]
    timer=Timer.scheduledTimer(withTimeInterval:15,repeats:false) { _ in self.finish(["pass":false,"error":"WebKit case timeout"]) }
    let previous=try! JSONSerialization.data(withJSONObject:results.last?["result"] ?? [:],options:[.sortedKeys])
    let json=String(data:previous,encoding:.utf8)!.replacingOccurrences(of:"<",with:"\\u003c")
    web.loadHTMLString(c.html.replacingOccurrences(of:"__PREVIOUS_RESULT__",with:json),baseURL:URL(string:c.origin))
  }
  func finish(_ result:Any) {
    timer?.invalidate();timer=nil
    results.append(["name":cases[index].name,"result":result])
    index+=1
    // Give the previous renderer's navigation/observer callbacks a chance to settle.
    DispatchQueue.main.async { self.next() }
  }
  func userContentController(_ userContentController:WKUserContentController,didReceive message:WKScriptMessage) { if timer != nil { finish(message.body) } }
  func webView(_ webView:WKWebView,didFail navigation:WKNavigation!,withError error:Error) { if timer != nil {finish(["pass":false,"error":error.localizedDescription])} }
}
if CommandLine.arguments[1] == "--cleanup" {
  let app=NSApplication.shared;app.setActivationPolicy(.accessory)
  let config=WKWebViewConfiguration();config.websiteDataStore = .nonPersistent()
  let initializer=WKWebView(frame:.zero,configuration:config)
  let manifest=URL(fileURLWithPath:CommandLine.arguments.last!)
  var ids=(try String(contentsOf:manifest,encoding:.utf8)).split(separator:"\n").compactMap{UUID(uuidString:String($0))}
  func nextCleanup() {
    guard let id=ids.popLast() else {try! "".write(to:manifest,atomically:true,encoding:.utf8);NSApp.terminate(nil);return}
    WKWebsiteDataStore.remove(forIdentifier:id) {error in if let error=error {fputs("cleanup failed \(error)\n",stderr);exit(3)};nextCleanup()}
  }
  nextCleanup();withExtendedLifetime(initializer){app.run()};exit(0)
}
let cases=try JSONDecoder().decode([Case].self,from:Data(contentsOf:URL(fileURLWithPath:CommandLine.arguments[1])))
let app=NSApplication.shared
app.setActivationPolicy(.accessory)
let runner=Runner(cases:cases)
runner.start();app.run()
