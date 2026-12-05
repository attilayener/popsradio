import Foundation
import XCTest
@testable import PopsRadioKit
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Signing a request (docs/protocol.md, "Signing a Request"), against the spec's test
/// vector. CryptoKit's Ed25519 signatures may be randomised (#293), so the vector is
/// checked by its signed text, byte for byte, and by verifying signatures, never by
/// comparing our signature's bytes with the vector's.
final class SigningTests: XCTestCase {
    /// The vector in docs/protocol.md "Test Vectors", read from the spec itself.
    struct Vector {
        let key: String, ts: Int64, nonce: String, signedText: String, sig: String
    }

    /// The secret key of test 1 in Section 7.1 of RFC 8032, which the vector uses.
    static let rfc8032Test1 = Data(bytes(hex: "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"))

    static func vector() throws -> Vector {
        let spec = try RepoSources.protocolSpec()
        let part = RepoSources.section(spec, from: "# Test Vectors", to: "# Versioning")
        func field(_ name: String) throws -> String {
            try XCTUnwrap(RepoSources.matches(#"^\#(name) += (\S+)"#, in: part).first?.first, name)
        }
        // The fenced blocks, in order: the parameters, the signed text, the signature.
        let blocks = RepoSources.matches(#"^~~~\n([\s\S]*?)\n~~~"#, in: part).map { $0[0] }
        XCTAssertEqual(blocks.count, 3)
        // The signed text's fourth line is folded onto a second line that starts with spaces.
        let signedText = blocks[1].replacingOccurrences(of: #"\n +"#, with: "", options: .regularExpression)
        // The signature is folded the same way, after "sig = ".
        let sig = blocks[2].replacingOccurrences(of: "sig = ", with: "")
            .components(separatedBy: .whitespacesAndNewlines).joined()
        return Vector(key: try field("key"), ts: try XCTUnwrap(Int64(try field("ts"))),
                      nonce: try field("nonce"), signedText: signedText, sig: sig)
    }

    func testTheVectorReadsFromTheSpec() throws {
        let v = try Self.vector()
        XCTAssertEqual(v.key.count, 43)
        XCTAssertEqual(v.nonce.count, 22)
        XCTAssertEqual(v.sig.count, 86)
        XCTAssertEqual(v.signedText.components(separatedBy: "\n").count, 5)
    }

    func testTheKeyOfRFC8032Test1IsTheVectorsKey() throws {
        let key = try Curve25519.Signing.PrivateKey(rawRepresentation: Self.rfc8032Test1)
        XCTAssertEqual(Base64URL.encode(key.publicKey.rawRepresentation), try Self.vector().key)
    }

    func testTheSignedTextMatchesTheVectorByteForByte() throws {
        let v = try Self.vector()
        let key = try Curve25519.Signing.PrivateKey(rawRepresentation: Self.rfc8032Test1)
        let signed = try RequestSigner.sign(
            method: "GET", url: "https://popsradio.example/radio/channels", body: nil,
            key: key, ts: v.ts, nonce: Data(0..<16))
        XCTAssertEqual(Array(signed.signedText.utf8), Array(v.signedText.utf8))
        XCTAssertEqual(signed.url, "https://popsradio.example/radio/channels?"
            + v.signedText.components(separatedBy: "\n")[3] + "&sig=" + signed.sig)
    }

    func testTheVectorsSignatureVerifiesWithItsKey() throws {
        let v = try Self.vector()
        let pub = try Curve25519.Signing.PublicKey(rawRepresentation: try XCTUnwrap(Base64URL.decode(v.key)))
        XCTAssertTrue(pub.isValidSignature(try XCTUnwrap(Base64URL.decode(v.sig)), for: Data(v.signedText.utf8)))
        XCTAssertFalse(pub.isValidSignature(try XCTUnwrap(Base64URL.decode(v.sig)), for: Data((v.signedText + "x").utf8)))
    }

    func testOurOwnSignatureOverTheVectorVerifies() throws {
        let v = try Self.vector()
        let key = try Curve25519.Signing.PrivateKey(rawRepresentation: Self.rfc8032Test1)
        let signed = try RequestSigner.sign(
            method: "GET", url: "https://popsradio.example/radio/channels", body: nil,
            key: key, ts: v.ts, nonce: Data(0..<16))
        XCTAssertEqual(signed.sig.count, 86)
        let sig = try XCTUnwrap(Base64URL.decode(signed.sig))
        XCTAssertTrue(key.publicKey.isValidSignature(sig, for: Data(v.signedText.utf8)))
    }

    /// Says on the log whether this platform's Ed25519 is RFC 8032's deterministic one,
    /// for #306: CryptoKit's is reported to be randomised. It passes either way.
    func testReportsWhetherEd25519SignaturesAreRandomised() throws {
        let v = try Self.vector()
        let key = try Curve25519.Signing.PrivateKey(rawRepresentation: Self.rfc8032Test1)
        let text = Data(v.signedText.utf8)
        let a = try key.signature(for: text), b = try key.signature(for: text)
        let same = Data(a) == Data(b)
        let matches = Base64URL.encode(Data(a)) == v.sig
        #if canImport(CryptoKit)
        let lib = "CryptoKit"
        #else
        let lib = "swift-crypto"
        #endif
        print("ED25519-REPORT (\(lib)): two signatures of the same text are \(same ? "identical (deterministic)" : "different (randomised)"); "
            + "the first \(matches ? "matches" : "does not match") the spec's vector byte for byte")
        XCTAssertTrue(key.publicKey.isValidSignature(a, for: text))
        XCTAssertTrue(key.publicKey.isValidSignature(b, for: text))
    }

    func testTheEmptyBodyHashIsTheSpecs() {
        XCTAssertEqual(RequestSigner.bodyHash(nil), "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU")
        XCTAssertEqual(RequestSigner.bodyHash(Data()), "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU")
    }

    func testABodyIsHashedIntoTheFifthLine() throws {
        let key = Curve25519.Signing.PrivateKey()
        let body = Data(#"{"alg":"Ed25519","model":"iPhone"}"#.utf8)
        let signed = try RequestSigner.sign(method: "POST", url: "https://s.example/radio/pair", body: body,
                                            key: key, ts: 1, nonce: Data(repeating: 0, count: 16))
        let lines = signed.signedText.components(separatedBy: "\n")
        XCTAssertEqual(lines[0], "overline-v1")
        XCTAssertEqual(lines[1], "POST")
        XCTAssertEqual(lines[2], "/radio/pair")
        XCTAssertEqual(lines[4], Base64URL.encode(Data(SHA256.hash(data: body))))
        XCTAssertNotEqual(lines[4], RequestSigner.bodyHash(nil))
    }

    func testAnExistingQueryIsKeptAndSignedBeforeTheKey() throws {
        let key = Curve25519.Signing.PrivateKey()
        let signed = try RequestSigner.sign(
            method: "GET", url: "wss://s.example/ref/AbC_12-x/ws?token=t%2Bk", body: nil,
            key: key, ts: 1764792000000, nonce: Data(0..<16))
        let pub = Base64URL.encode(key.publicKey.rawRepresentation)
        let query = "token=t%2Bk&key=\(pub)&ts=1764792000000&nonce=AAECAwQFBgcICQoLDA0ODw"
        XCTAssertEqual(signed.signedText.components(separatedBy: "\n")[2], "/ref/AbC_12-x/ws")
        XCTAssertEqual(signed.signedText.components(separatedBy: "\n")[3], query)
        XCTAssertEqual(signed.url, "wss://s.example/ref/AbC_12-x/ws?\(query)&sig=\(signed.sig)")
        XCTAssertTrue(signed.url.hasSuffix("&sig=" + signed.sig), "sig is last")
    }

    func testThePathIsSignedAsSentPercentEncodingAndAll() throws {
        let signed = try RequestSigner.sign(
            method: "GET", url: "https://s.example/ref/a%2Fb/ws", body: nil,
            key: Curve25519.Signing.PrivateKey(), ts: 1, nonce: Data(count: 16))
        XCTAssertEqual(signed.signedText.components(separatedBy: "\n")[2], "/ref/a%2Fb/ws")
    }

    func testAURLWithNoPathSignsSlash() throws {
        let signed = try RequestSigner.sign(method: "GET", url: "https://s.example", body: nil,
                                            key: Curve25519.Signing.PrivateKey(), ts: 1, nonce: Data(count: 16))
        XCTAssertEqual(signed.signedText.components(separatedBy: "\n")[2], "/")
        XCTAssertTrue(signed.url.hasPrefix("https://s.example/?key="), signed.url)
    }

    func testTheMethodIsInCapitals() throws {
        let signed = try RequestSigner.sign(method: "post", url: "https://s.example/radio/pair", body: nil,
                                            key: Curve25519.Signing.PrivateKey(), ts: 1, nonce: Data(count: 16))
        XCTAssertEqual(signed.signedText.components(separatedBy: "\n")[1], "POST")
    }

    func testANewNonceIsSixteenRandomBytes() {
        let a = RequestSigner.newNonce(), b = RequestSigner.newNonce()
        XCTAssertEqual(a.count, 16)
        XCTAssertEqual(Base64URL.encode(a).count, 22)
        XCTAssertNotEqual(a, b)
    }

    func testBase64URLHasNoPaddingAndRoundTrips() {
        let raw = Data([0xfb, 0xff, 0xfe, 0x00, 0x01])
        XCTAssertEqual(Base64URL.encode(raw), "-__-AAE")
        XCTAssertEqual(Base64URL.decode("-__-AAE"), raw)
        XCTAssertNil(Base64URL.decode("not base64!"))
    }
}
