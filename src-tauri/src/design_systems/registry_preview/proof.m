// Standalone AppKit harness. Run only with the owned synthetic document.
#import "surface.m"

static void pump(double seconds) {
    NSDate *until = [NSDate dateWithTimeIntervalSinceNow:seconds];
    while ([until timeIntervalSinceNow] > 0) {
        [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:until];
    }
}

int main(int argc, char **argv) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp finishLaunching];
        NSWindow *w = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,600,400)
            styleMask:(NSWindowStyleMaskTitled | NSWindowStyleMaskFullSizeContentView) backing:NSBackingStoreBuffered defer:NO];
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        WKWebView *sibling = [[WKWebView alloc] initWithFrame:w.contentView.bounds configuration:config];
        [w.contentView addSubview:sibling];
        NSHTTPCookie *cookie = [NSHTTPCookie cookieWithProperties:@{
            NSHTTPCookieName:@"fixture",NSHTTPCookieValue:@"1",
            NSHTTPCookieDomain:@"example.invalid",NSHTTPCookiePath:@"/"}];
        __block BOOL stored = NO;
        WKHTTPCookieStore *store = sibling.configuration.websiteDataStore.httpCookieStore;
        [store setCookie:cookie completionHandler:^{
            [sibling.configuration.websiteDataStore.httpCookieStore getAllCookies:^(NSArray<NSHTTPCookie *> *all) {
                for (NSHTTPCookie *candidate in all) {
                    if ([candidate.name isEqual:cookie.name] && [candidate.domain isEqual:cookie.domain]
                        && [candidate.value isEqual:cookie.value]) stored = YES;
                }
            }];
        }];
        for (int i=0; i<100 && !stored; ++i) pump(0.05);
        if (!stored) return 4;
        NSString *html = [NSString stringWithContentsOfFile:@(argv[1]) encoding:NSUTF8StringEncoding error:nil];
        NSString *channel = [NSString stringWithContentsOfFile:@(argv[2]) encoding:NSUTF8StringEncoding error:nil];
        void *handle = ff_preview_start((__bridge void *)sibling,html.UTF8String,"fixture-v1",channel.UTF8String);
        if (!handle) return 2;
        for (int i=0; i<150 && ff_preview_status(handle)==0; ++i) pump(0.05);
        if (ff_preview_status(handle)!=1) return 3;
        __weak WKWebView *view = ((__bridge FFPreview *)handle).view;
        if (view.configuration.websiteDataStore.persistent) return 4;
        __block BOOL isolated = NO;
        [view.configuration.websiteDataStore.httpCookieStore getAllCookies:^(NSArray *all){ isolated = all.count==0; }];
        ff_preview_update(handle,10,20,250,120,"{\"click\":true}");
        pump(1.0);
        if (!isolated || !view || view.hidden || view.frame.size.width != 250) return 5;
        ff_preview_update(handle,12,24,240,140,"{\"check\":true}");
        pump(0.5);
        // CSS starts below the title bar even when the WebView extends behind it.
        NSRect region = [view convertRect:view.bounds toView:nil];
        if (NSMinX(region) != 12 || NSHeight(region) != 140 ||
            NSMaxY(region) != NSMaxY(w.contentLayoutRect) - 24) return 9;
        __block BOOL changed = NO;
        [view evaluateJavaScript:@"window.stillHere === true" completionHandler:^(id result,NSError *error){
            changed = !error && [result isEqual:@YES];
        }];
        pump(0.5);
        if (!changed) return 6;
        ff_preview_update(handle,0,0,0,0,"{}");
        pump(0.2);
        if (!view.hidden) return 7;
        ff_preview_update(handle,12,24,240,140,"{\"fail\":true}");
        pump(0.1);
        if (!view || view.hidden) return 10;
        for (int i=0; i<100 && ff_preview_status(handle)==1; ++i) pump(0.05);
        if (ff_preview_status(handle)!=-1 || view.superview) return 11;
        ff_preview_close(handle);
        pump(0.5);
        if (view.superview || w.contentView.subviews.count != 1) return 8;

        // Normal teardown must also detach a live view with a pending error monitor.
        handle = ff_preview_start((__bridge void *)sibling,html.UTF8String,"fixture-v1",channel.UTF8String);
        if (!handle) return 12;
        for (int i=0; i<150 && ff_preview_status(handle)==0; ++i) pump(0.05);
        if (ff_preview_status(handle)!=1 || w.contentView.subviews.count != 2) return 13;
        ff_preview_close(handle);
        pump(0.5);
        if (w.contentView.subviews.count != 1) return 14;
    }
    return 0;
}
