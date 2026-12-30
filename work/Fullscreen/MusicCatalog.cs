using System;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web;
using System.Web.Script.Serialization;

namespace Prism
{
    internal static class MusicCatalog
    {
        private static readonly HttpClient Http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
        {
            Timeout = TimeSpan.FromSeconds(8), MaxResponseContentBufferSize = 5 * 1024 * 1024
        };
        private static readonly Regex VideoId = new Regex(@"^[A-Za-z0-9_-]{11}$");
        private static readonly Regex Isrc = new Regex(@"^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$");

        internal static Func<Task<string>> Resolve(Uri request)
        {
            var parameters = HttpUtility.ParseQueryString(request.Query);
            string query = (parameters["q"] ?? "").Trim();
            string id = parameters["id"] ?? "";
            bool validQuery = query.Length > 0 && query.Length <= 160;
            switch (request.AbsolutePath)
            {
                case "/catalog/search":
                    if (validQuery) return () => Search(query, parameters["kind"] == "video");
                    break;
                case "/catalog/radio":
                    if (VideoId.IsMatch(id)) return () => Radio(id);
                    break;
                case "/catalog/video":
                    if (VideoId.IsMatch(id)) return () => VideoInfo(id, false);
                    break;
                case "/catalog/captions":
                    if (VideoId.IsMatch(id)) return () => VideoInfo(id, true);
                    break;
                case "/catalog/auto-captions":
                    if (VideoId.IsMatch(id)) return () => VideoInfo(id, true, true);
                    break;
                case "/catalog/lyrics":
                    if (validQuery) return () => Http.GetStringAsync("https://lrc.red/search.json?q=" + Uri.EscapeDataString(query));
                    break;
                case "/catalog/ttml":
                    if (Isrc.IsMatch(id)) return () => LyricDocument(id);
                    break;
            }
            return null;
        }

        private static async Task<string> Search(string query, bool video)
        {
            var client = new { clientName = "WEB_REMIX", clientVersion = "1.20261118.01.00", hl = "en", gl = "IN" };
            string body = new JavaScriptSerializer().Serialize(new {
                context = new { client }, query,
                @params = video ? "EgWKAQIQAWoKEAMQBBAJEAoQBQ%3D%3D" : "EgWKAQIIAWoKEAMQBBAJEAoQBQ%3D%3D"
            });
            using (var payload = new StringContent(body, Encoding.UTF8, "application/json"))
            using (var response = await Http.PostAsync("https://music.youtube.com/youtubei/v1/search?prettyPrint=false", payload))
            {
                response.EnsureSuccessStatusCode();
                return await response.Content.ReadAsStringAsync();
            }
        }

        private static async Task<string> Radio(string id)
        {
            var client = new { clientName = "WEB_REMIX", clientVersion = "1.20261118.01.00", hl = "en", gl = "IN" };
            string body = new JavaScriptSerializer().Serialize(new { context = new { client }, videoId = id, playlistId = "RDAMVM" + id, isAudioOnly = true });
            using (var payload = new StringContent(body, Encoding.UTF8, "application/json"))
            using (var response = await Http.PostAsync("https://music.youtube.com/youtubei/v1/next?prettyPrint=false", payload))
            {
                response.EnsureSuccessStatusCode();
                return await response.Content.ReadAsStringAsync();
            }
        }

        private static async Task<string> VideoInfo(string id, bool captions, bool automatic = false)
        {
            string html = await Http.GetStringAsync("https://www.youtube.com/watch?v=" + id + "&hl=en");
            var serializer = new JavaScriptSerializer();
            if (captions)
            {
                var tracks = Regex.Match(html, @"""captionTracks""\s*:\s*(\[\{.*?\}\])", RegexOptions.Singleline);
                if (!tracks.Success) return null;
                var urls = Regex.Matches(tracks.Groups[1].Value, @"""baseUrl""\s*:\s*(""[^""]+"")");
                foreach (Match match in urls)
                {
                    string url = serializer.Deserialize<string>(match.Groups[1].Value);
                    Uri uri;
                    if (!Uri.TryCreate(new Uri("https://www.youtube.com"), url, out uri) || uri.Scheme != "https" ||
                        uri.Host != "www.youtube.com" || !uri.IsDefaultPort || uri.UserInfo.Length > 0 ||
                        uri.AbsolutePath != "/api/timedtext" || HttpUtility.ParseQueryString(uri.Query)["v"] != id) continue;
                    var query = HttpUtility.ParseQueryString(uri.Query);
                    if ((query["kind"] == "asr") != automatic) continue;
                    string document = await Http.GetStringAsync(uri.AbsoluteUri + "&fmt=json3");
                    if (!String.IsNullOrWhiteSpace(document)) return document;
                }
                return null;
            }
            var length = Regex.Match(html, @"""lengthSeconds""\s*:\s*""([0-9]{1,7})""");
            var title = Regex.Match(html, @"<meta name=""title"" content=""([^""]+)""");
            int seconds;
            return serializer.Serialize(new {
                seconds = Int32.TryParse(length.Groups[1].Value, out seconds) ? seconds : 0,
                title = HttpUtility.HtmlDecode(title.Groups[1].Value)
            });
        }

        private static async Task<string> LyricDocument(string id)
        {
            using (var response = await Http.GetAsync("https://lrc.red/s/" + id + ".ttml"))
            {
                if (response.StatusCode == System.Net.HttpStatusCode.NotFound) return null;
                response.EnsureSuccessStatusCode();
                string xml = await response.Content.ReadAsStringAsync();
                return new JavaScriptSerializer().Serialize(new { xml });
            }
        }
    }
}
