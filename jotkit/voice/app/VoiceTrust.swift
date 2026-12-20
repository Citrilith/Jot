import Foundation
import Security

/// The phone build receives only the public leaf certificate. Trust is scoped
/// to this session and the certificate and hostname must both match.
final class VoiceTrust: NSObject, URLSessionDelegate, URLSessionTaskDelegate {
  let host: String
  let certificate: Data
  init(host: String, certificate: Data) {
    self.host = host
    self.certificate = certificate
  }

  func urlSession(
    _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
    completionHandler:
      @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    let space = challenge.protectionSpace
    guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      space.host == host, let trust = space.serverTrust,
      let pinned = SecCertificateCreateWithData(nil, certificate as CFData),
      SecTrustSetAnchorCertificates(trust, [pinned] as CFArray) == errSecSuccess,
      SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
      SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
      SecTrustEvaluateWithError(trust, nil),
      let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
      let leaf = chain.first, SecCertificateCopyData(leaf) as Data == certificate
    else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    completionHandler(.useCredential, URLCredential(trust: trust))
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping @Sendable (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
