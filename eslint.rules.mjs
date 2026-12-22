/**
 * Local ESLint rules, the `quakeshack/*` plugin of `eslint.config.mjs`.
 */

/**
 * The statements of a control statement's block are on their own lines.
 *
 * `if (!entity) { return; }` is not written on one line here; the style guide puts the block on the following lines.
 * Only the blocks of `if`/`else`, the loops and `try`/`catch`/`finally` are checked: a one-line arrow function or
 * getter is not a control statement. A block with a comment inside is reported but not fixed.
 * @type {import('eslint').Rule.RuleModule}
 */
const blockOnOwnLines = {
  meta: {
    type: 'layout',
    docs: {
      description: 'Require the statements of the block of a control statement to be on their own lines.',
    },
    fixable: 'whitespace',
    schema: [],
    messages: {
      ownLines: 'Put the statements of this block on their own lines.',
    },
  },

  create(context) {
    const { sourceCode } = context;

    /**
     * Reports a block of a control statement that has statements and starts and ends on one line.
     * @param {import('estree').Node | null | undefined} block The body of the statement.
     */
    function check(block) {
      if (block === null || block === undefined || block.type !== 'BlockStatement') {
        return;
      }

      const { loc } = block;

      if (block.body.length === 0 || !loc || loc.start.line !== loc.end.line) {
        return;
      }

      context.report({
        node: block,
        messageId: 'ownLines',
        fix(fixer) {
          if (sourceCode.getCommentsInside(block).length > 0) {
            return null;
          }

          // the indentation of the line the block starts on, which is the one of its control statement
          const indent = /^\s*/.exec(sourceCode.lines[loc.start.line - 1])?.[0] ?? '';
          const statements = block.body.map((statement) => `${indent}  ${sourceCode.getText(statement)}`);

          return fixer.replaceText(block, `{\n${statements.join('\n')}\n${indent}}`);
        },
      });
    }

    return {
      IfStatement(node) {
        check(node.consequent);
        check(node.alternate);
      },
      ForStatement(node) {
        check(node.body);
      },
      ForInStatement(node) {
        check(node.body);
      },
      ForOfStatement(node) {
        check(node.body);
      },
      WhileStatement(node) {
        check(node.body);
      },
      DoWhileStatement(node) {
        check(node.body);
      },
      TryStatement(node) {
        check(node.block);
        check(node.handler?.body);
        check(node.finalizer);
      },
    };
  },
};

/** Iterator types a function's declared return type names when the function hands back a lazy walk. */
const ITERATOR_TYPE_NAMES = new Set([
  'Generator',
  'AsyncGenerator',
  'Iterator',
  'AsyncIterator',
  'IterableIterator',
  'AsyncIterableIterator',
  'ArrayIterator',
  'MapIterator',
  'SetIterator',
  'StringIterator',
]);

/** Names the iterator protocol fixes (`Map`, `Set` and arrays have them), allowed without the prefix. */
const ITERATOR_PROTOCOL_NAMES = new Set(['values', 'keys', 'entries']);

/** `iterate` or `Iterate`, after an optional `_`, then the end or a word boundary of camelCase. */
const ITERATE_PREFIX = /^_?[iI]terate(?![a-z])/;

/**
 * A generator, or a function declared to return an iterator, has a name starting with `iterate` (`Iterate` where
 * methods are PascalCase).
 *
 * A lazy walk behaves unlike an array: it sees changes made while it runs and is used up after one loop, and nothing
 * else at the call site says which of the two it got. Checked: generator functions, methods and object members
 * (`*name()`), named generator function expressions, a variable holding an anonymous generator, and functions, methods,
 * abstract methods and interface method signatures whose return type annotation names an iterator type
 * (`IterableIterator<T>`, `Generator<T>`, ...; not `Iterable<T>`, which an array satisfies). Computed names
 * (`[Symbol.iterator]`), getters, setters and the iterator protocol's `values`, `keys` and `entries` are left alone.
 * Not fixable: a rename reaches every caller.
 * @type {import('eslint').Rule.RuleModule}
 */
const iteratePrefix = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Require generators and functions returning an iterator to be named iterate*/Iterate*.',
    },
    schema: [],
    messages: {
      prefix: '`{{name}}` returns a lazy iterator: start its name with `iterate` (`Iterate` where methods are PascalCase).',
    },
  },

  create(context) {
    /**
     * Tells whether a return type annotation names an iterator type.
     * @param {any} returnType The function's `returnType`, a `TSTypeAnnotation` or nothing.
     * @returns {boolean} True for `Generator<...>`, `IterableIterator<...>` and the like.
     */
    function returnsIterator(returnType) {
      const type = returnType?.typeAnnotation;

      return type?.type === 'TSTypeReference'
        && type.typeName.type === 'Identifier'
        && ITERATOR_TYPE_NAMES.has(type.typeName.name);
    }

    /**
     * Tells whether a function hands back a lazy walk.
     * @param {any} fn A function node, or the value of a method signature.
     * @returns {boolean} True for a generator or a declared iterator return type.
     */
    function isLazy(fn) {
      return fn.generator === true || returnsIterator(fn.returnType);
    }

    /**
     * Reports a name without the prefix.
     * @param {any} node The node to report.
     * @param {string} name The name it declares.
     */
    function check(node, name) {
      if (ITERATE_PREFIX.test(name) || ITERATOR_PROTOCOL_NAMES.has(name)) {
        return;
      }

      context.report({ node, messageId: 'prefix', data: { name } });
    }

    /**
     * Checks a class or object member holding a function.
     * @param {any} node A method, property or signature node.
     * @param {any} fn The function it holds.
     */
    function checkMember(node, fn) {
      if (node.computed || node.kind === 'get' || node.kind === 'set' || !fn || !isLazy(fn)) {
        return;
      }

      switch (node.key.type) {
        case 'Identifier':
        case 'PrivateIdentifier':
          check(node.key, node.key.name);
          break;
        default:
          break;
      }
    }

    /**
     * Tells whether a node is a function expression.
     * @param {any} node Any node, or nothing.
     * @returns {boolean} True for a function or arrow function expression.
     */
    function isFunctionExpression(node) {
      return node?.type === 'FunctionExpression' || node?.type === 'ArrowFunctionExpression';
    }

    return {
      FunctionDeclaration(node) {
        if (node.id && isLazy(node)) {
          check(node.id, node.id.name);
        }
      },
      FunctionExpression(node) {
        if (node.id && isLazy(node)) {
          check(node.id, node.id.name);
        }
      },
      VariableDeclarator(node) {
        const { init } = /** @type {any} */ (node);

        if (node.id.type === 'Identifier' && isFunctionExpression(init) && !init.id && isLazy(init)) {
          check(node.id, node.id.name);
        }
      },
      MethodDefinition(node) {
        checkMember(node, node.value);
      },
      Property(node) {
        if (node.method || isFunctionExpression(node.value)) {
          checkMember(node, node.value);
        }
      },
      PropertyDefinition(node) {
        if (isFunctionExpression(node.value)) {
          checkMember(node, node.value);
        }
      },
      /** @param {any} node An abstract method, whose value is a body-less function. */
      TSAbstractMethodDefinition(node) {
        checkMember(node, node.value);
      },
      /** @param {any} node A method of an interface or object type. */
      TSMethodSignature(node) {
        checkMember(node, node);
      },
      /** @param {any} node A function overload or `declare function`. */
      TSDeclareFunction(node) {
        if (node.id && isLazy(node)) {
          check(node.id, node.id.name);
        }
      },
    };
  },
};

export default {
  rules: {
    'block-on-own-lines': blockOnOwnLines,
    'iterate-prefix': iteratePrefix,
  },
};
