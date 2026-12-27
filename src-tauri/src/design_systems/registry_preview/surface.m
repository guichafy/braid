#import <WebKit/WebKit.h>

// Keep system link actions and file transfers outside the component surface.
@interface FFPreviewView : WKWebView
@end

@implementation FFPreviewView
- (void)rightMouseDown:(NSEvent *)event {}
- (NSMenu *)menuForEvent:(NSEvent *)event { return nil; }
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender { return NSDragOperationNone; }
- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender { return NO; }
@end

// This sibling view has no Tauri scripts, protocol handlers, file grants,
// shared cookie store or message handlers.
@interface FFPreview : NSObject <WKNavigationDelegate, WKUIDelegate>
@property (weak) NSView *parent;
@property WKWebView *view;
@property NSString *channel;
@property NSString *revision;
@property BOOL mainAllowed;
@property BOOL childAllowed;
@property (atomic) int status;
@end

@implementation FFPreview
- (void)close {
    self.status = -1;
    [self.view stopLoading];
    [self.view removeFromSuperview];
    self.view = nil;
}

- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSString *url = action.request.URL.absoluteString;
    BOOL allow = NO;
    if (action.targetFrame && !action.shouldPerformDownload && action.navigationType == WKNavigationTypeOther) {
        if (action.targetFrame.mainFrame && self.mainAllowed && [url isEqual:@"about:blank"]) {
            self.mainAllowed = NO;
            allow = YES;
        } else if (!action.targetFrame.mainFrame && self.childAllowed && [url isEqual:@"about:srcdoc"]) {
            self.childAllowed = NO;
            allow = YES;
        }
    }
    decide(allow ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)view decidePolicyForNavigationResponse:(WKNavigationResponse *)response
    decisionHandler:(void (^)(WKNavigationResponsePolicy))decide {
    NSString *url = response.response.URL.absoluteString;
    decide(response.canShowMIMEType && [url isEqual:(response.isForMainFrame ? @"about:blank" : @"about:srcdoc")]
        ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
}

- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation {
    self.mainAllowed = self.childAllowed = NO;
    __weak FFPreview *weak = self;
    [view callAsyncJavaScript:self.channel arguments:@{@"revision": self.revision}
        inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id result, NSError *error) {
        FFPreview *owner = weak;
        if (!owner.view || owner.status != 0) return;
        if (error || ![result isEqual:@YES]) { [owner close]; return; }
        // The ready promise settles once. Watch a separate, latched signal so
        // late render errors also detach the view without another update.
        [owner.view callAsyncJavaScript:@"return await window.previewFailure" arguments:@{}
            inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(__unused id value, __unused NSError *failure) {
            [weak close];
        }];
        owner.status = 1;
    }];
}

- (void)webView:(WKWebView *)view didFailNavigation:(WKNavigation *)nav withError:(NSError *)error { [self close]; }
- (void)webView:(WKWebView *)view didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)error { [self close]; }
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)view { [self close]; }

- (void)webView:(WKWebView *)view runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))completion {
    completion(nil);
}

- (void)webView:(WKWebView *)view requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
    initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type
    decisionHandler:(void (^)(WKPermissionDecision))decide {
    decide(WKPermissionDecisionDeny);
}

- (WKWebView *)webView:(WKWebView *)view createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
    forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    return nil;
}

- (void)load:(NSString *)html rules:(WKContentRuleList *)rules {
    NSView *parent = self.parent;
    if (!rules || !parent.superview || self.status != 0) { [self close]; return; }
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    config.defaultWebpagePreferences.lockdownModeEnabled = YES;
    if (!config.defaultWebpagePreferences.lockdownModeEnabled || config.websiteDataStore.persistent) {
        [self close];
        return;
    }
    config.userContentController = [WKUserContentController new];
    [config.userContentController addContentRuleList:rules];
    self.view = [[FFPreviewView alloc] initWithFrame:NSMakeRect(0, 0, 1, 1) configuration:config];
    self.view.hidden = YES;
    self.view.navigationDelegate = self;
    self.view.UIDelegate = self;
    [self.view unregisterDraggedTypes];
    [parent.superview addSubview:self.view positioned:NSWindowAbove relativeTo:parent];
    self.mainAllowed = self.childAllowed = YES;
    [self.view loadHTMLString:html baseURL:nil];
}
@end

bool ff_preview_supported(void) {
#if defined(__arm64__)
    if (@available(macOS 26.0, *)) return NSProcessInfo.processInfo.operatingSystemVersion.majorVersion == 26;
#endif
    return false;
}

// Main thread only. The Rust owner consumes this retain exactly once in close.
void *ff_preview_start(void *parent, const char *document, const char *revision, const char *channel) {
    if (!ff_preview_supported() || !NSThread.isMainThread || !parent) return NULL;
    FFPreview *preview = [FFPreview new];
    preview.parent = (__bridge NSView *)parent;
    preview.channel = @(channel);
    preview.revision = @(revision);
    NSString *html = @(document);
    // Install the deny rule before loading even the fixed wrapper.
    NSString *rules = @"[{\"trigger\":{\"url-filter\":\".*\"},\"action\":{\"type\":\"block\"}},"
        "{\"trigger\":{\"url-filter\":\"^about:\"},\"action\":{\"type\":\"ignore-previous-rules\"}},"
        "{\"trigger\":{\"url-filter\":\"^data:\",\"resource-type\":[\"image\",\"font\"]},\"action\":{\"type\":\"ignore-previous-rules\"}}]";
    __weak FFPreview *weak = preview;
    [WKContentRuleListStore.defaultStore compileContentRuleListForIdentifier:@"figmify-preview-v1"
        encodedContentRuleList:rules completionHandler:^(WKContentRuleList *list, NSError *error) {
        [weak load:html rules:error ? nil : list];
    }];
    return (__bridge_retained void *)preview;
}

int ff_preview_status(void *handle) {
    return ((__bridge FFPreview *)handle).status;
}

void ff_preview_update(void *handle, double x, double y, double width, double height, const char *json) {
    FFPreview *owner = (__bridge FFPreview *)handle;
    NSString *data = @(json);
    dispatch_async(dispatch_get_main_queue(), ^{
        NSView *parent = owner.parent;
        WKWebView *view = owner.view;
        if (owner.status != 1 || !parent.superview || view.superview != parent.superview) {
            [owner close];
            return;
        }
        // The WebView can extend under the title bar. CSS measures from the
        // visible viewport, so position the sibling in window coordinates.
        NSRect viewport = NSIntersectionRect([parent convertRect:parent.bounds toView:nil],
                                             parent.window.contentLayoutRect);
        NSRect box = NSMakeRect(NSMinX(viewport) + x, NSMaxY(viewport) - y - height, width, height);
        view.hidden = NSIsEmptyRect(box) || !NSContainsRect(viewport, box);
        if (view.hidden) return;
        view.frame = [parent.superview convertRect:box fromView:nil];
        __weak FFPreview *weak = owner;
        [view callAsyncJavaScript:@"return window.previewUpdate?.(JSON.parse(data))"
            arguments:@{@"data":data} inFrame:nil inContentWorld:WKContentWorld.pageWorld
            completionHandler:^(id result, NSError *error) {
            if (error || ![result isEqual:@YES]) [weak close];
        }];
    });
}

void ff_preview_close(void *handle) {
    FFPreview *owner = (__bridge_transfer FFPreview *)handle;
    owner.status = -1;
    dispatch_async(dispatch_get_main_queue(), ^{ [owner close]; });
}
