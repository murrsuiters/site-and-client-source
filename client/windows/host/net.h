#pragma once
// HTTP (net.c)
void net_init(const char* origin, const char* data_dir);
void net_set_engine_base(const char* base);
char* net_rewrite_url(const char* url);  // malloc'd
const char* net_user_agent(void);
const char* net_origin(void);  // https://reggies-client.com (no trailing slash)
// A blocking request from the site's origin with the session cookies. Returns the body (malloc'd) or NULL.
char* net_request_sync(const char* method, const char* url, long* status);
// A new curl handle with the player's TLS settings (on Windows, the system certificate store).
void* net_easy(void);
